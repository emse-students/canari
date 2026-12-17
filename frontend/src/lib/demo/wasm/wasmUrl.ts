/**
 * The URL a demo build gives the WASM binaries: an EMPTY but valid module, as a data URL, so the
 * loaders' `fetch` succeeds with `application/wasm` and nothing is requested from the network.
 */
const EMPTY_WASM_URL = 'data:application/wasm;base64,AGFzbQEAAAA=';

export default EMPTY_WASM_URL;
