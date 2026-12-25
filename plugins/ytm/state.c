// Instance-scoped visitorData cache for org.vehicoule.ytm.
//
// Blood rejects top-level mutable `let` ("a top-level value is a `const`"),
// so the production dispatcher cannot hold a module-level `VisitorState` in
// Blood code. This C shim provides the equivalent of the Rust reference's
// `static VISITOR_DATA: Mutex<Option<String>>` (vehicule-plugins/plugins/ytm/
// src/lib.rs): a static buffer in wasm linear memory (.bss) that persists
// across `vehicoule_invoke` calls on the same wasm instance.
//
// The buffer stores at most MAX_VISITOR_DATA_BYTES (2048) bytes, matching
// common.blood. A length of 0 means "not cached".
//
// Byte-at-a-time access mirrors the SDK's chunked host-block pattern
// (sdk/host.c vpl_load_u8 / vpl_store_u8) and avoids any pointer/slice FFI
// complexity. On native `blood test` builds these are ordinary C statics;
// the unit tests never touch them (they thread VisitorState explicitly
// through the injectable-fetch handlers).

#define YTM_VISITOR_DATA_CAP 2048

static char ytm_visitor_data[YTM_VISITOR_DATA_CAP];
static unsigned long long ytm_visitor_data_len = 0;

// Returns the cached visitorData length in bytes (0 = not cached).
unsigned long long ytm_state_visitor_len(void) {
    return ytm_visitor_data_len;
}

// Reads the byte at index `i` of the cached visitorData (0 when out of bounds).
unsigned int ytm_state_visitor_read(unsigned long long i) {
    if (i >= ytm_visitor_data_len) return 0;
    return (unsigned char)ytm_visitor_data[i];
}

// Clears the cached visitorData (length reset to 0).
void ytm_state_visitor_clear(void) {
    ytm_visitor_data_len = 0;
}

// Writes one byte at index `i`. Indices beyond the cap are ignored.
void ytm_state_visitor_write_byte(unsigned long long i, unsigned int byte) {
    if (i < YTM_VISITOR_DATA_CAP) {
        ytm_visitor_data[i] = (char)(byte & 0xFF);
    }
}

// Sets the cached visitorData length after the bytes have been written.
// Lengths beyond the cap are clamped.
void ytm_state_visitor_set_len(unsigned long long len) {
    if (len > YTM_VISITOR_DATA_CAP) len = YTM_VISITOR_DATA_CAP;
    ytm_visitor_data_len = len;
}
