//! Standalone error-path conformance runner for Vehicoule Blood Wasm plugins.
//!
//! Executes the ordered, consume-at-most-once JSON specs in
//! `conformance/fixtures/errors/` against a single plugin Wasm module, driving
//! the real `extism:host/env` host-function ABI through `wasmi`.
//!
//! Unlike the reference runner's first-match-wins exchange lookup, this runner
//! implements the normative matching semantics from
//! `conformance/fixtures/errors/README.md`:
//!
//! 1. Exchanges are tried in file order; each is consumed at most once per
//!    invocation (warmup phases have their own exchange lists).
//! 2. An incoming host `http_request` matches an exchange when the method
//!    (case-insensitive), the exact URL, and all `bodyContains` needles match.
//! 3. The first unconsumed matching exchange is consumed and its response
//!    returned. A request matching no unconsumed exchange is a fixture
//!    violation (the invocation fails; no 404 is synthesized).
//! 4. At the end of the invocation every exchange must be consumed and the
//!    host `http_request` count must equal `expect.httpRequestCount`.
//!
//! Usage:
//!   vehicoule-error-conformance --wasm <plugin.wasm> --fixtures <dir-or-file> [--plugin-id <id>]
//!
//! Exit codes: 0 = all selected specs passed, 1 = at least one spec failed,
//! 2 = usage / preflight / fixture-loading error.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde::Deserialize;
use serde_json::Value;
use wasmi::{Caller, Config, Engine, Linker, Module, Store};
use wasmparser::{
    AbstractHeapType, ExternalKind, HeapType, Parser, Payload, TypeRef, ValType, Validator,
    WasmFeatures,
};

// ---------------------------------------------------------------------------
// Host limits (pinned by the Vehicoule host contract)
// ---------------------------------------------------------------------------

const MAX_MODULE_BYTES: usize = 8 * 1024 * 1024; // 8 MiB
const MAX_MEMORY_PAGES: u64 = 256; // 256 * 64 KiB = 16 MiB linear memory
const MAX_FUNCREF_TABLE_ELEMENTS: u64 = 16_384;
const FUEL_PER_INVOCATION: u64 = 250_000_000;
const MAX_HTTP_CALLS_PER_INVOCATION: usize = 12;
const MAX_HOST_ALLOC_BYTES: usize = 8 * 1024 * 1024; // 8 MiB live host blocks
const MAX_HTTP_RESPONSE_BYTES: usize = 2 * 1024 * 1024; // 2 MiB per response body
const MAX_CAPTURED_LOGS: usize = 64;

const HOST_MODULE: &str = "extism:host/env";

/// The full `extism:host/env` function surface a plugin may import.
const ALLOWED_HOST_FUNCTIONS: &[&str] = &[
    "alloc",
    "free",
    "length",
    "length_unsafe",
    "load_u8",
    "load_u64",
    "store_u8",
    "store_u64",
    "input_length",
    "input_load_u8",
    "input_load_u64",
    "output_set",
    "error_set",
    "http_request",
    "http_status_code",
    "http_headers",
    "log_warn",
    "log_info",
    "log_debug",
    "log_error",
    "log_trace",
];

// ---------------------------------------------------------------------------
// Fixture spec model (conformance/fixtures/errors/*.json, specVersion 1)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SpecFile {
    spec_version: u32,
    id: String,
    plugin_id: String,
    title: String,
    #[serde(default)]
    #[allow(dead_code)]
    description: String,
    #[serde(default)]
    #[allow(dead_code)]
    audit_refs: Vec<String>,
    #[serde(default)]
    warmup: Vec<PhaseSpec>,
    invocation: Value,
    exchanges: Vec<ExchangeSpec>,
    expect: ExpectSpec,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PhaseSpec {
    invocation: Value,
    exchanges: Vec<ExchangeSpec>,
    expect: ExpectSpec,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExchangeSpec {
    method: String,
    url: String,
    #[serde(default)]
    body_contains: Vec<String>,
    status_code: i64,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    #[serde(default)]
    body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExpectSpec {
    ok: bool,
    /// Subset match on the error object; the special key `absent` lists fields
    /// that must not be present. Any other key must deep-equal the actual value.
    #[serde(default)]
    error: Option<Value>,
    /// Recursive subset match on the result object.
    #[serde(default)]
    result_subset: Option<Value>,
    http_request_count: usize,
}

// ---------------------------------------------------------------------------
// Runtime exchange (one spec exchange + consumption state)
// ---------------------------------------------------------------------------

struct RuntimeExchange {
    method_upper: String,
    url: String,
    needles: Vec<String>,
    status: i32,
    headers_json: Vec<u8>,
    body: Vec<u8>,
    consumed: bool,
}

impl RuntimeExchange {
    fn describe(&self, index: usize) -> String {
        format!("#{index} {} {}", self.method_upper, self.url)
    }
}

fn build_runtime_exchanges(specs: &[ExchangeSpec]) -> Result<Vec<RuntimeExchange>, String> {
    specs
        .iter()
        .enumerate()
        .map(|(i, ex)| {
            if !(100..=599).contains(&ex.status_code) {
                return Err(format!(
                    "exchange #{i} ({} {}): invalid statusCode {}",
                    ex.method, ex.url, ex.status_code
                ));
            }
            if ex.body.len() > MAX_HTTP_RESPONSE_BYTES {
                return Err(format!(
                    "exchange #{i} ({} {}): body {} bytes exceeds {} byte HTTP response limit",
                    ex.method,
                    ex.url,
                    ex.body.len(),
                    MAX_HTTP_RESPONSE_BYTES
                ));
            }
            Ok(RuntimeExchange {
                method_upper: ex.method.to_ascii_uppercase(),
                url: ex.url.clone(),
                needles: ex.body_contains.clone(),
                status: ex.status_code as i32,
                headers_json: serde_json::to_vec(&ex.headers).unwrap_or_else(|_| b"{}".to_vec()),
                body: ex.body.clone().into_bytes(),
                consumed: false,
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Host state: block allocator + input/output + ordered exchange matching
// ---------------------------------------------------------------------------

struct RunnerState {
    input: Vec<u8>,
    output_offset: u64,
    output_len: u64,
    next_offset: u64,
    blocks: Vec<(u64, Vec<u8>)>,
    last_idx: usize,
    alive_bytes: usize,
    last_http_status: i32,
    last_http_headers: Vec<u8>,
    exchanges: Vec<RuntimeExchange>,
    http_count: usize,
    violations: Vec<String>,
    logs: Vec<String>,
}

impl RunnerState {
    fn new() -> Self {
        Self {
            input: Vec::new(),
            output_offset: 0,
            output_len: 0,
            next_offset: 1,
            blocks: Vec::with_capacity(32),
            last_idx: 0,
            alive_bytes: 0,
            last_http_status: 0,
            last_http_headers: b"{}".to_vec(),
            exchanges: Vec::new(),
            http_count: 0,
            violations: Vec::new(),
            logs: Vec::new(),
        }
    }

    /// Reset all per-invocation host state. The wasm store (linear memory,
    /// globals) is intentionally untouched so warmup phases on the same
    /// instance can establish plugin-side state (e.g. cached visitorData).
    fn reset_phase(&mut self, input: Vec<u8>, exchanges: Vec<RuntimeExchange>) {
        self.input = input;
        self.output_offset = 0;
        self.output_len = 0;
        self.next_offset = 1;
        self.blocks.clear();
        self.last_idx = 0;
        self.alive_bytes = 0;
        self.last_http_status = 0;
        self.last_http_headers = b"{}".to_vec();
        self.exchanges = exchanges;
        self.http_count = 0;
        self.violations.clear();
        self.logs.clear();
    }

    fn check_alloc_limit(&mut self, len: usize) -> Result<(), wasmi::Error> {
        let exceeds = match self.alive_bytes.checked_add(len) {
            Some(total) => total > MAX_HOST_ALLOC_BYTES,
            None => true,
        };
        if len > MAX_HOST_ALLOC_BYTES || exceeds {
            let msg = format!(
                "host alloc limit exceeded: {}+{} bytes > {} byte limit",
                self.alive_bytes, len, MAX_HOST_ALLOC_BYTES
            );
            self.violations.push(msg.clone());
            return Err(wasmi::Error::new(msg));
        }
        Ok(())
    }

    fn alloc(&mut self, len: usize) -> Result<u64, wasmi::Error> {
        self.check_alloc_limit(len)?;
        let base = self.next_offset;
        self.next_offset = base + (len as u64).max(1);
        self.last_idx = self.blocks.len();
        self.alive_bytes += len;
        self.blocks.push((base, vec![0u8; len]));
        Ok(base)
    }

    fn alloc_bytes(&mut self, bytes: Vec<u8>) -> Result<u64, wasmi::Error> {
        self.check_alloc_limit(bytes.len())?;
        let base = self.next_offset;
        self.next_offset = base + (bytes.len() as u64).max(1);
        self.last_idx = self.blocks.len();
        self.alive_bytes += bytes.len();
        self.blocks.push((base, bytes));
        Ok(base)
    }

    fn find_block(&mut self, addr: u64) -> Option<usize> {
        if let Some((base, buf)) = self.blocks.get(self.last_idx) {
            if addr >= *base && addr < *base + buf.len() as u64 {
                return Some(self.last_idx);
            }
        }
        let pos = self.blocks.partition_point(|(b, _)| *b <= addr);
        if pos == 0 {
            return None;
        }
        let idx = pos - 1;
        let (base, buf) = &self.blocks[idx];
        if addr >= *base && addr < *base + buf.len() as u64 {
            self.last_idx = idx;
            Some(idx)
        } else {
            None
        }
    }

    fn get_block(&mut self, off: u64) -> Option<&[u8]> {
        let idx = self.find_block(off)?;
        let (base, buf) = &self.blocks[idx];
        (*base == off).then_some(buf.as_slice())
    }

    fn free(&mut self, off: u64) {
        if let Ok(idx) = self.blocks.binary_search_by_key(&off, |(b, _)| *b) {
            self.alive_bytes = self.alive_bytes.saturating_sub(self.blocks[idx].1.len());
            self.blocks.remove(idx);
            self.last_idx = 0;
        }
    }

    /// Ordered, consume-at-most-once exchange matching (normative semantics
    /// from conformance/fixtures/errors/README.md). A request matching no
    /// unconsumed exchange is a fixture violation: the invocation traps.
    fn handle_http(&mut self, req_off: u64, body_off: u64) -> Result<u64, wasmi::Error> {
        if self.http_count >= MAX_HTTP_CALLS_PER_INVOCATION {
            let msg = format!(
                "http call limit exceeded: more than {MAX_HTTP_CALLS_PER_INVOCATION} host http_request calls in one invocation"
            );
            self.violations.push(msg.clone());
            return Err(wasmi::Error::new(msg));
        }
        let req_bytes = self.get_block(req_off).unwrap_or(&[]).to_vec();
        let req_body = if body_off == 0 {
            String::new()
        } else {
            String::from_utf8_lossy(self.get_block(body_off).unwrap_or(&[])).into_owned()
        };
        let req: Value = serde_json::from_slice(&req_bytes).unwrap_or(Value::Null);
        let url = req["url"].as_str().unwrap_or("").to_string();
        let method = req["method"]
            .as_str()
            .unwrap_or("GET")
            .to_ascii_uppercase();

        let match_idx = self.exchanges.iter().position(|ex| {
            !ex.consumed
                && ex.method_upper == method
                && ex.url == url
                && ex.needles.iter().all(|n| req_body.contains(n.as_str()))
        });

        match match_idx {
            Some(idx) => {
                let (status, headers_json, body) = {
                    let ex = &mut self.exchanges[idx];
                    ex.consumed = true;
                    (ex.status, ex.headers_json.clone(), ex.body.clone())
                };
                self.http_count += 1;
                self.last_http_status = status;
                self.last_http_headers = headers_json;
                self.alloc_bytes(body)
            }
            None => {
                let consumed_note = if self.exchanges.iter().any(|ex| {
                    ex.consumed && ex.method_upper == method && ex.url == url
                }) {
                    " (an identical exchange was already consumed)"
                } else {
                    ""
                };
                let msg = format!(
                    "fixture violation: no unconsumed exchange matches {method} {url}{consumed_note}"
                );
                self.violations.push(msg.clone());
                Err(wasmi::Error::new(msg))
            }
        }
    }

    fn capture_log(&mut self, off: u64) {
        if self.logs.len() >= MAX_CAPTURED_LOGS {
            return;
        }
        let msg = self
            .get_block(off)
            .map(|b| String::from_utf8_lossy(b).into_owned())
            .unwrap_or_else(|| format!("<unresolvable log offset {off}>"));
        self.logs.push(msg);
    }
}

// ---------------------------------------------------------------------------
// Linker: the full extism:host/env ABI
// ---------------------------------------------------------------------------

fn build_linker(engine: &Engine) -> Linker<RunnerState> {
    let mut linker = Linker::new(engine);
    let m = HOST_MODULE;
    linker
        .func_wrap(m, "alloc", |mut c: Caller<'_, RunnerState>, len: u64| {
            c.data_mut().alloc(len as usize)
        })
        .unwrap();
    linker
        .func_wrap(m, "free", |mut c: Caller<'_, RunnerState>, off: u64| {
            c.data_mut().free(off)
        })
        .unwrap();
    linker
        .func_wrap(m, "length", |mut c: Caller<'_, RunnerState>, off: u64| {
            c.data_mut()
                .get_block(off)
                .map(|b| b.len() as u64)
                .unwrap_or(0)
        })
        .unwrap();
    linker
        .func_wrap(
            m,
            "length_unsafe",
            |mut c: Caller<'_, RunnerState>, off: u64| {
                c.data_mut()
                    .get_block(off)
                    .map(|b| b.len() as u64)
                    .unwrap_or(0)
            },
        )
        .unwrap();
    linker
        .func_wrap(
            m,
            "load_u8",
            |mut c: Caller<'_, RunnerState>, off: u64| -> u32 {
                let st = c.data_mut();
                st.find_block(off)
                    .map(|i| st.blocks[i].1[(off - st.blocks[i].0) as usize] as u32)
                    .unwrap_or(0)
            },
        )
        .unwrap();
    linker
        .func_wrap(
            m,
            "load_u64",
            |mut c: Caller<'_, RunnerState>, off: u64| -> u64 {
                let st = c.data_mut();
                st.find_block(off)
                    .and_then(|i| {
                        let rel = (off - st.blocks[i].0) as usize;
                        st.blocks[i]
                            .1
                            .get(rel..rel + 8)
                            .and_then(|s| s.try_into().ok())
                            .map(u64::from_le_bytes)
                    })
                    .unwrap_or(0)
            },
        )
        .unwrap();
    linker
        .func_wrap(
            m,
            "store_u8",
            |mut c: Caller<'_, RunnerState>, off: u64, val: u32| {
                let st = c.data_mut();
                if let Some(i) = st.find_block(off) {
                    let base = st.blocks[i].0;
                    st.blocks[i].1[(off - base) as usize] = val as u8;
                }
            },
        )
        .unwrap();
    linker
        .func_wrap(
            m,
            "store_u64",
            |mut c: Caller<'_, RunnerState>, off: u64, val: u64| {
                let st = c.data_mut();
                if let Some(i) = st.find_block(off) {
                    let rel = (off - st.blocks[i].0) as usize;
                    if let Some(sl) = st.blocks[i].1.get_mut(rel..rel + 8) {
                        sl.copy_from_slice(&val.to_le_bytes());
                    }
                }
            },
        )
        .unwrap();
    linker
        .func_wrap(m, "input_length", |c: Caller<'_, RunnerState>| {
            c.data().input.len() as u64
        })
        .unwrap();
    linker
        .func_wrap(
            m,
            "input_load_u8",
            |c: Caller<'_, RunnerState>, off: u64| {
                c.data().input.get(off as usize).copied().unwrap_or(0) as u32
            },
        )
        .unwrap();
    linker
        .func_wrap(
            m,
            "input_load_u64",
            |c: Caller<'_, RunnerState>, off: u64| {
                let i = off as usize;
                c.data()
                    .input
                    .get(i..i + 8)
                    .and_then(|s| s.try_into().ok())
                    .map(u64::from_le_bytes)
                    .unwrap_or(0)
            },
        )
        .unwrap();
    linker
        .func_wrap(
            m,
            "output_set",
            |mut c: Caller<'_, RunnerState>, off: u64, len: u64| {
                c.data_mut().output_offset = off;
                c.data_mut().output_len = len;
            },
        )
        .unwrap();
    linker
        .func_wrap(m, "error_set", |_: Caller<'_, RunnerState>, _off: u64| {})
        .unwrap();
    linker
        .func_wrap(
            m,
            "http_request",
            |mut c: Caller<'_, RunnerState>, r: u64, b: u64| c.data_mut().handle_http(r, b),
        )
        .unwrap();
    linker
        .func_wrap(m, "http_status_code", |c: Caller<'_, RunnerState>| {
            c.data().last_http_status
        })
        .unwrap();
    linker
        .func_wrap(m, "http_headers", |mut c: Caller<'_, RunnerState>| {
            let h = c.data().last_http_headers.clone();
            c.data_mut().alloc_bytes(h)
        })
        .unwrap();
    for log_fn in [
        "log_warn",
        "log_info",
        "log_debug",
        "log_error",
        "log_trace",
    ] {
        linker
            .func_wrap(m, log_fn, |mut c: Caller<'_, RunnerState>, off: u64| {
                c.data_mut().capture_log(off);
            })
            .unwrap();
    }
    linker
}

// ---------------------------------------------------------------------------
// Preflight: static Wasm policy checks
// ---------------------------------------------------------------------------

fn is_funcref(rt: wasmparser::RefType) -> bool {
    matches!(
        rt.heap_type(),
        HeapType::Abstract {
            ty: AbstractHeapType::Func,
            ..
        }
    )
}

fn preflight_wasm(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_MODULE_BYTES {
        return Err(format!(
            "module size {} bytes exceeds {} byte limit",
            bytes.len(),
            MAX_MODULE_BYTES
        ));
    }
    // SIMD is intentionally absent from the feature set: any SIMD128
    // instruction fails validation below.
    let features = WasmFeatures::FLOATS
        | WasmFeatures::MUTABLE_GLOBAL
        | WasmFeatures::SATURATING_FLOAT_TO_INT
        | WasmFeatures::SIGN_EXTENSION
        | WasmFeatures::MULTI_VALUE
        | WasmFeatures::BULK_MEMORY
        | WasmFeatures::REFERENCE_TYPES;
    let mut validator = Validator::new_with_features(features);
    let allowed: BTreeSet<&str> = ALLOWED_HOST_FUNCTIONS.iter().copied().collect();
    // Keep type indices aligned with the type section: None for non-func types.
    let mut types: Vec<Option<(Vec<ValType>, Vec<ValType>)>> = Vec::new();
    let mut imp_funcs: Vec<u32> = Vec::new();
    let mut def_funcs: Vec<u32> = Vec::new();
    let mut has_invoke = false;

    for payload in Parser::new(0).parse_all(bytes) {
        let payload = payload.map_err(|e| format!("wasm parse: {e}"))?;
        validator
            .payload(&payload)
            .map_err(|e| format!("wasm validate: {e}"))?;
        match payload {
            Payload::StartSection { .. } => return Err("start section forbidden".into()),
            Payload::TypeSection(r) => {
                for g in r {
                    for st in g.map_err(|e| e.to_string())?.into_types() {
                        match st.composite_type.inner {
                            wasmparser::CompositeInnerType::Func(f) => {
                                types.push(Some((f.params().to_vec(), f.results().to_vec())))
                            }
                            _ => types.push(None),
                        }
                    }
                }
            }
            Payload::ImportSection(r) => {
                for imp in r {
                    let imp = imp.map_err(|e| e.to_string())?;
                    if imp.module != HOST_MODULE || !allowed.contains(imp.name) {
                        return Err(format!(
                            "disallowed import: {}/{}",
                            imp.module, imp.name
                        ));
                    }
                    match imp.ty {
                        TypeRef::Func(idx) => imp_funcs.push(idx),
                        _ => {
                            return Err(format!(
                                "non-function import: {}/{}",
                                imp.module, imp.name
                            ))
                        }
                    }
                }
            }
            Payload::FunctionSection(r) => {
                for idx in r {
                    def_funcs.push(idx.map_err(|e| e.to_string())?);
                }
            }
            Payload::MemorySection(r) => {
                for mem in r {
                    let mem = mem.map_err(|e| e.to_string())?;
                    if mem.initial > MAX_MEMORY_PAGES {
                        return Err(format!(
                            "memory initial {} pages exceeds {} page limit",
                            mem.initial, MAX_MEMORY_PAGES
                        ));
                    }
                    if let Some(max) = mem.maximum {
                        if max > MAX_MEMORY_PAGES {
                            return Err(format!(
                                "memory maximum {max} pages exceeds {MAX_MEMORY_PAGES} page limit"
                            ));
                        }
                    }
                }
            }
            Payload::TableSection(r) => {
                for tbl in r {
                    let tbl = tbl.map_err(|e| e.to_string())?;
                    if is_funcref(tbl.ty.element_type) {
                        if tbl.ty.initial > MAX_FUNCREF_TABLE_ELEMENTS {
                            return Err(format!(
                                "funcref table initial {} elements exceeds {} element limit",
                                tbl.ty.initial, MAX_FUNCREF_TABLE_ELEMENTS
                            ));
                        }
                        if let Some(max) = tbl.ty.maximum {
                            if max > MAX_FUNCREF_TABLE_ELEMENTS {
                                return Err(format!(
                                    "funcref table maximum {max} elements exceeds {MAX_FUNCREF_TABLE_ELEMENTS} element limit"
                                ));
                            }
                        }
                    }
                }
            }
            Payload::ExportSection(r) => {
                for ex in r {
                    let ex = ex.map_err(|e| e.to_string())?;
                    if ex.name == "vehicoule_invoke" && ex.kind == ExternalKind::Func {
                        let i = ex.index as usize;
                        let ty_idx = if i < imp_funcs.len() {
                            imp_funcs[i]
                        } else {
                            def_funcs[i - imp_funcs.len()]
                        };
                        if let Some(Some((params, results))) = types.get(ty_idx as usize) {
                            if params.is_empty() && results.as_slice() == [ValType::I32] {
                                has_invoke = true;
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if !has_invoke {
        return Err("missing vehicoule_invoke: () -> i32 export".into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Invocation + expectation checking
// ---------------------------------------------------------------------------

struct PhaseOutcome {
    envelope: Value,
    http_count: usize,
    unconsumed: Vec<String>,
    logs: Vec<String>,
}

struct PhaseFailure {
    messages: Vec<String>,
    logs: Vec<String>,
}

impl PhaseFailure {
    fn new(message: impl Into<String>, logs: Vec<String>) -> Self {
        Self {
            messages: vec![message.into()],
            logs,
        }
    }
}

fn run_phase(
    store: &mut Store<RunnerState>,
    invoke: &wasmi::TypedFunc<(), i32>,
    invocation: &Value,
    exchanges: Vec<RuntimeExchange>,
) -> Result<PhaseOutcome, PhaseFailure> {
    store
        .set_fuel(FUEL_PER_INVOCATION)
        .map_err(|e| PhaseFailure::new(format!("set_fuel failed: {e}"), Vec::new()))?;
    let input = serde_json::to_vec(invocation)
        .map_err(|e| PhaseFailure::new(format!("serialize invocation: {e}"), Vec::new()))?;
    store.data_mut().reset_phase(input, exchanges);

    let call_result = invoke.call(&mut *store, ());
    let st = store.data_mut();
    let logs = st.logs.clone();
    let violations = st.violations.clone();
    let http_count = st.http_count;
    let unconsumed: Vec<String> = st
        .exchanges
        .iter()
        .enumerate()
        .filter(|(_, ex)| !ex.consumed)
        .map(|(i, ex)| ex.describe(i))
        .collect();

    match call_result {
        Err(e) => {
            if violations.is_empty() {
                Err(PhaseFailure::new(format!("plugin trapped: {e}"), logs))
            } else {
                Err(PhaseFailure {
                    messages: violations,
                    logs,
                })
            }
        }
        Ok(rc) => {
            if rc != 0 {
                return Err(PhaseFailure::new(
                    format!("plugin returned non-zero vehicoule_invoke code {rc}"),
                    logs,
                ));
            }
            if !violations.is_empty() {
                return Err(PhaseFailure {
                    messages: violations,
                    logs,
                });
            }
            let off = st.output_offset;
            let len = st.output_len as usize;
            let block = st
                .get_block(off)
                .ok_or_else(|| PhaseFailure::new(format!("output block at offset {off} not found (output_set never called?)"), logs.clone()))?;
            if len > block.len() {
                return Err(PhaseFailure::new(
                    format!("output length {len} exceeds host block size {}", block.len()),
                    logs,
                ));
            }
            let envelope: Value = serde_json::from_slice(&block[..len])
                .map_err(|e| PhaseFailure::new(format!("invalid JSON envelope: {e}"), logs.clone()))?;
            Ok(PhaseOutcome {
                envelope,
                http_count,
                unconsumed,
                logs,
            })
        }
    }
}

/// Recursive subset match: every key in `expected` must exist in `actual`
/// with a matching value (objects recurse, all other values compare exactly).
fn subset_match(expected: &Value, actual: &Value, path: &str, failures: &mut Vec<String>) {
    match expected {
        Value::Object(exp_map) => match actual.as_object() {
            Some(act_map) => {
                for (k, v) in exp_map {
                    let child = format!("{path}.{k}");
                    match act_map.get(k) {
                        Some(av) => subset_match(v, av, &child, failures),
                        None => failures.push(format!("{child}: missing (expected {v})")),
                    }
                }
            }
            None => failures.push(format!("{path}: expected object subset, got {actual}")),
        },
        _ => {
            if expected != actual {
                failures.push(format!("{path}: expected {expected}, got {actual}"));
            }
        }
    }
}

fn truncate_value(v: &Value, max: usize) -> String {
    let s = serde_json::to_string(v).unwrap_or_default();
    if s.len() <= max {
        s
    } else {
        format!("{}…({} bytes total)", &s[..max], s.len())
    }
}

fn check_expect(label: &str, expect: &ExpectSpec, outcome: &PhaseOutcome) -> Vec<String> {
    let mut failures = Vec::new();
    let env = &outcome.envelope;

    let ok = env.get("ok").and_then(Value::as_bool);
    let Some(ok) = ok else {
        failures.push(format!(
            "{label}: envelope missing boolean 'ok' field: {}",
            truncate_value(env, 400)
        ));
        return failures;
    };

    if ok != expect.ok {
        failures.push(format!(
            "{label}: expected ok={}, got ok={} (envelope: {})",
            expect.ok,
            ok,
            truncate_value(env, 400)
        ));
    }

    // Contract invariants: plugins never emit plugin_failure or a subcode.
    if let Some(err) = env.get("error") {
        if err.get("code").and_then(Value::as_str) == Some("plugin_failure") {
            failures.push(format!("{label}: guest emitted plugin_failure"));
        }
        if err.get("subcode").is_some() {
            failures.push(format!("{label}: guest emitted subcode"));
        }
    }

    if expect.ok {
        if let Some(subset) = &expect.result_subset {
            match env.get("result") {
                Some(actual) => {
                    let mut sub_failures = Vec::new();
                    subset_match(subset, actual, "result", &mut sub_failures);
                    failures.extend(sub_failures.into_iter().map(|f| format!("{label}: {f}")));
                }
                None => failures.push(format!(
                    "{label}: expected ok=true with a result, but envelope has no 'result' field"
                )),
            }
        }
    } else if let Some(err_expect) = &expect.error {
        match env.get("error") {
            Some(Value::Object(actual_err)) => {
                if let Value::Object(exp_map) = err_expect {
                    for (k, v) in exp_map {
                        if k == "absent" {
                            if let Value::Array(fields) = v {
                                for f in fields {
                                    if let Some(fname) = f.as_str() {
                                        if let Some(present) = actual_err.get(fname) {
                                            failures.push(format!(
                                                "{label}: error field '{fname}' must be absent but is present: {present}"
                                            ));
                                        }
                                    }
                                }
                            }
                        } else {
                            match actual_err.get(k) {
                                Some(av) if av == v => {}
                                Some(av) => failures.push(format!(
                                    "{label}: error.{k}: expected {v}, got {av}"
                                )),
                                None => failures.push(format!(
                                    "{label}: error.{k}: expected {v}, field missing"
                                )),
                            }
                        }
                    }
                } else {
                    failures.push(format!("{label}: expect.error must be a JSON object"));
                }
            }
            Some(other) => failures.push(format!(
                "{label}: expected an error object, got {}",
                truncate_value(other, 200)
            )),
            None => failures.push(format!(
                "{label}: expected ok=false with an error, but envelope has no 'error' field"
            )),
        }
    }

    if outcome.http_count != expect.http_request_count {
        failures.push(format!(
            "{label}: expected httpRequestCount={}, got {} host http_request calls",
            expect.http_request_count, outcome.http_count
        ));
    }

    if !outcome.unconsumed.is_empty() {
        failures.push(format!(
            "{label}: {} exchange(s) never consumed: {}",
            outcome.unconsumed.len(),
            outcome.unconsumed.join(", ")
        ));
    }

    failures
}

// ---------------------------------------------------------------------------
// Spec execution
// ---------------------------------------------------------------------------

fn run_spec(
    engine: &Engine,
    linker: &Linker<RunnerState>,
    wasm_bytes: &[u8],
    spec: &SpecFile,
) -> Result<(), PhaseFailure> {
    let module = Module::new(engine, wasm_bytes)
        .map_err(|e| PhaseFailure::new(format!("module compile failed: {e}"), Vec::new()))?;
    // Fresh instance per spec: specs are independent; warmup phases within a
    // spec share this instance to establish plugin-side state.
    let mut store = Store::new(engine, RunnerState::new());
    let inst = linker
        .instantiate_and_start(&mut store, &module)
        .map_err(|e| PhaseFailure::new(format!("instantiate failed: {e}"), Vec::new()))?;
    let invoke = inst
        .get_typed_func::<(), i32>(&store, "vehicoule_invoke")
        .map_err(|e| PhaseFailure::new(format!("vehicoule_invoke lookup failed: {e}"), Vec::new()))?;

    for (i, phase) in spec.warmup.iter().enumerate() {
        let label = format!("warmup[{i}]");
        let exchanges = build_runtime_exchanges(&phase.exchanges)
            .map_err(|e| PhaseFailure::new(format!("{label}: {e}"), Vec::new()))?;
        let outcome = run_phase(&mut store, &invoke, &phase.invocation, exchanges)?;
        let failures = check_expect(&label, &phase.expect, &outcome);
        if !failures.is_empty() {
            return Err(PhaseFailure {
                messages: failures,
                logs: outcome.logs,
            });
        }
    }

    let exchanges = build_runtime_exchanges(&spec.exchanges)
        .map_err(|e| PhaseFailure::new(format!("invocation: {e}"), Vec::new()))?;
    let outcome = run_phase(&mut store, &invoke, &spec.invocation, exchanges)?;
    let failures = check_expect("invocation", &spec.expect, &outcome);
    if !failures.is_empty() {
        return Err(PhaseFailure {
            messages: failures,
            logs: outcome.logs,
        });
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// CLI + fixture loading
// ---------------------------------------------------------------------------

const USAGE: &str = "\
Usage: vehicoule-error-conformance --wasm <plugin.wasm> --fixtures <dir-or-file> [--plugin-id <id>]

Options:
  --wasm <path>       Path to the plugin Wasm module (required)
  --fixtures <path>   Directory of *.json specs, or a single spec file (required)
  --plugin-id <id>    Only run specs whose pluginId matches (e.g. org.vehicoule.lrclib)
  -h, --help          Show this help

Exit codes: 0 = all selected specs passed, 1 = some spec failed,
            2 = usage / preflight / fixture-loading error";

struct Cli {
    wasm: PathBuf,
    fixtures: PathBuf,
    plugin_id: Option<String>,
}

fn parse_args(args: &[String]) -> Result<Cli, String> {
    let mut wasm: Option<PathBuf> = None;
    let mut fixtures: Option<PathBuf> = None;
    let mut plugin_id: Option<String> = None;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--wasm" => {
                wasm = Some(PathBuf::from(
                    iter.next().ok_or("missing value for --wasm")?,
                ));
            }
            "--fixtures" => {
                fixtures = Some(PathBuf::from(
                    iter.next().ok_or("missing value for --fixtures")?,
                ));
            }
            "--plugin-id" => {
                plugin_id = Some(iter.next().ok_or("missing value for --plugin-id")?.clone());
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(Cli {
        wasm: wasm.ok_or("--wasm is required")?,
        fixtures: fixtures.ok_or("--fixtures is required")?,
        plugin_id,
    })
}

enum LoadedSpec {
    Ok(PathBuf, SpecFile),
    ParseError(PathBuf, String),
}

fn load_specs(path: &Path) -> Result<Vec<LoadedSpec>, String> {
    let files: Vec<PathBuf> = if path.is_dir() {
        let mut entries: Vec<PathBuf> = std::fs::read_dir(path)
            .map_err(|e| format!("cannot read fixtures dir {}: {e}", path.display()))?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|e| e == "json"))
            .collect();
        entries.sort();
        entries
    } else if path.is_file() {
        vec![path.to_path_buf()]
    } else {
        return Err(format!("fixtures path {} does not exist", path.display()));
    };
    if files.is_empty() {
        return Err(format!(
            "no .json fixture files found in {}",
            path.display()
        ));
    }
    let mut out = Vec::with_capacity(files.len());
    for f in files {
        match std::fs::read_to_string(&f) {
            Ok(raw) => match serde_json::from_str::<SpecFile>(&raw) {
                Ok(spec) => {
                    if spec.spec_version != 1 {
                        out.push(LoadedSpec::ParseError(
                            f.clone(),
                            format!("unsupported specVersion {} (expected 1)", spec.spec_version),
                        ));
                    } else {
                        out.push(LoadedSpec::Ok(f, spec));
                    }
                }
                Err(e) => out.push(LoadedSpec::ParseError(f.clone(), format!("spec parse error: {e}"))),
            },
            Err(e) => out.push(LoadedSpec::ParseError(f.clone(), format!("read error: {e}"))),
        }
    }
    Ok(out)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let cli = match parse_args(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("error: {e}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };

    let wasm_bytes = match std::fs::read(&cli.wasm) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("error: cannot read wasm {}: {e}", cli.wasm.display());
            return ExitCode::from(2);
        }
    };
    if let Err(e) = preflight_wasm(&wasm_bytes) {
        eprintln!("error: preflight failed for {}: {e}", cli.wasm.display());
        return ExitCode::from(2);
    }

    let loaded = match load_specs(&cli.fixtures) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("error: {e}");
            return ExitCode::from(2);
        }
    };

    let mut selected: Vec<(PathBuf, SpecFile)> = Vec::new();
    let mut parse_errors: Vec<(PathBuf, String)> = Vec::new();
    let mut skipped = 0usize;
    for item in loaded {
        match item {
            LoadedSpec::Ok(path, spec) => {
                if let Some(pid) = &cli.plugin_id {
                    if &spec.plugin_id != pid {
                        skipped += 1;
                        continue;
                    }
                }
                selected.push((path, spec));
            }
            LoadedSpec::ParseError(path, err) => parse_errors.push((path, err)),
        }
    }

    if selected.is_empty() && parse_errors.is_empty() {
        eprintln!(
            "error: no specs selected (plugin-id filter {:?} matched nothing)",
            cli.plugin_id
        );
        return ExitCode::from(2);
    }

    println!("vehicoule-error-conformance {}", env!("CARGO_PKG_VERSION"));
    println!(
        "  wasm:     {} ({} bytes)",
        cli.wasm.display(),
        wasm_bytes.len()
    );
    println!("  fixtures: {}", cli.fixtures.display());
    match &cli.plugin_id {
        Some(pid) => println!("  filter:   pluginId == {pid}"),
        None => println!("  filter:   <none>"),
    }
    println!(
        "  specs:    {} selected, {} skipped, {} parse error(s)",
        selected.len(),
        skipped,
        parse_errors.len()
    );
    println!();

    let mut cfg = Config::default();
    cfg.consume_fuel(true);
    let engine = Engine::new(&cfg);
    let linker = build_linker(&engine);

    let mut passed = 0usize;
    let mut failed = 0usize;

    for (_path, spec) in &selected {
        match run_spec(&engine, &linker, &wasm_bytes, spec) {
            Ok(()) => {
                passed += 1;
                println!("PASS  {} — {}", spec.id, spec.title);
            }
            Err(failure) => {
                failed += 1;
                println!("FAIL  {} — {}", spec.id, spec.title);
                for msg in &failure.messages {
                    println!("        - {msg}");
                }
                for log in &failure.logs {
                    println!("        log: {log}");
                }
            }
        }
    }

    for (path, err) in &parse_errors {
        failed += 1;
        println!("FAIL  {} (fixture file)", path.display());
        println!("        - {err}");
    }

    println!();
    println!(
        "result: {passed} passed, {failed} failed, {skipped} skipped{}",
        if cli.plugin_id.is_some() {
            " (plugin-id filter)"
        } else {
            ""
        }
    );

    if failed > 0 {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
