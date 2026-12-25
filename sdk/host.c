// Extism host ABI shim for Vehicoule Blood plugins.
//
// Declares exactly the 16 `extism:host/env` imports allowed by the signed
// catalog `requiredHostImports` and the wasmi conformance runner preflight.
// No `var_get`/`var_set`, no `log_*`: the runner rejects them at preflight.
//
// Each import is declared with __attribute__((import_module, import_name))
// and wrapped in a clean C symbol (vpl_* prefix to avoid collisions with
// compiler-rt builtins like free/alloc) that Blood `extern service` binds to.
// Pattern matches vehicule-blood/probes/wasm/host.c.
//
// When compiled for wasm32 (`__wasm__`), the imports are real wasm imports.
// For native test builds, no-op stubs are provided so `blood test` links.

#ifdef __wasm__

// ---- Buffer allocation -----------------------------------------------------

__attribute__((import_module("extism:host/env"), import_name("alloc")))
extern unsigned long long imported_alloc(unsigned long long len);
unsigned long long vpl_alloc(unsigned long long len) { return imported_alloc(len); }

__attribute__((import_module("extism:host/env"), import_name("free")))
extern void imported_free(unsigned long long off);
void vpl_free(unsigned long long off) { imported_free(off); }

__attribute__((import_module("extism:host/env"), import_name("length")))
extern unsigned long long imported_length(unsigned long long off);
unsigned long long vpl_length(unsigned long long off) { return imported_length(off); }

__attribute__((import_module("extism:host/env"), import_name("length_unsafe")))
extern unsigned long long imported_length_unsafe(unsigned long long off);
unsigned long long vpl_length_unsafe(unsigned long long off) { return imported_length_unsafe(off); }

// ---- Block load/store (host blocks are external to linear memory) ----------

__attribute__((import_module("extism:host/env"), import_name("load_u8")))
extern unsigned int imported_load_u8(unsigned long long off);
unsigned int vpl_load_u8(unsigned long long off) { return imported_load_u8(off); }

__attribute__((import_module("extism:host/env"), import_name("load_u64")))
extern unsigned long long imported_load_u64(unsigned long long off);
unsigned long long vpl_load_u64(unsigned long long off) { return imported_load_u64(off); }

__attribute__((import_module("extism:host/env"), import_name("store_u8")))
extern void imported_store_u8(unsigned long long off, unsigned int val);
void vpl_store_u8(unsigned long long off, unsigned int val) { imported_store_u8(off, val); }

__attribute__((import_module("extism:host/env"), import_name("store_u64")))
extern void imported_store_u64(unsigned long long off, unsigned long long val);
void vpl_store_u64(unsigned long long off, unsigned long long val) { imported_store_u64(off, val); }

// ---- Input -----------------------------------------------------------------

__attribute__((import_module("extism:host/env"), import_name("input_length")))
extern unsigned long long imported_input_length(void);
unsigned long long vpl_input_length(void) { return imported_input_length(); }

__attribute__((import_module("extism:host/env"), import_name("input_load_u8")))
extern unsigned int imported_input_load_u8(unsigned long long off);
unsigned int vpl_input_load_u8(unsigned long long off) { return imported_input_load_u8(off); }

__attribute__((import_module("extism:host/env"), import_name("input_load_u64")))
extern unsigned long long imported_input_load_u64(unsigned long long off);
unsigned long long vpl_input_load_u64(unsigned long long off) { return imported_input_load_u64(off); }

// ---- Output / error --------------------------------------------------------

__attribute__((import_module("extism:host/env"), import_name("output_set")))
extern void imported_output_set(unsigned long long off, unsigned long long len);
void vpl_output_set(unsigned long long off, unsigned long long len) { imported_output_set(off, len); }

__attribute__((import_module("extism:host/env"), import_name("error_set")))
extern void imported_error_set(unsigned long long off);
void vpl_error_set(unsigned long long off) { imported_error_set(off); }

// ---- HTTP ------------------------------------------------------------------

__attribute__((import_module("extism:host/env"), import_name("http_request")))
extern unsigned long long imported_http_request(unsigned long long req_off, unsigned long long body_off);
unsigned long long vpl_http_request(unsigned long long req_off, unsigned long long body_off) {
    return imported_http_request(req_off, body_off);
}

__attribute__((import_module("extism:host/env"), import_name("http_status_code")))
extern int imported_http_status_code(void);
int vpl_http_status_code(void) { return imported_http_status_code(); }

__attribute__((import_module("extism:host/env"), import_name("http_headers")))
extern unsigned long long imported_http_headers(void);
unsigned long long vpl_http_headers(void) { return imported_http_headers(); }

#else // !__wasm__ — native test stubs (no-op; contract tests don't touch the host)

unsigned long long vpl_alloc(unsigned long long len) { (void)len; return 0; }
void vpl_free(unsigned long long off) { (void)off; }
unsigned long long vpl_length(unsigned long long off) { (void)off; return 0; }
unsigned long long vpl_length_unsafe(unsigned long long off) { (void)off; return 0; }
unsigned int vpl_load_u8(unsigned long long off) { (void)off; return 0; }
unsigned long long vpl_load_u64(unsigned long long off) { (void)off; return 0; }
void vpl_store_u8(unsigned long long off, unsigned int val) { (void)off; (void)val; }
void vpl_store_u64(unsigned long long off, unsigned long long val) { (void)off; (void)val; }
unsigned long long vpl_input_length(void) { return 0; }
unsigned int vpl_input_load_u8(unsigned long long off) { (void)off; return 0; }
unsigned long long vpl_input_load_u64(unsigned long long off) { (void)off; return 0; }
void vpl_output_set(unsigned long long off, unsigned long long len) { (void)off; (void)len; }
void vpl_error_set(unsigned long long off) { (void)off; }
unsigned long long vpl_http_request(unsigned long long req_off, unsigned long long body_off) {
    (void)req_off; (void)body_off; return 0;
}
int vpl_http_status_code(void) { return 0; }
unsigned long long vpl_http_headers(void) { return 0; }

#endif // __wasm__
