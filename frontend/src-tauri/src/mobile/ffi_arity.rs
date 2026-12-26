//! Pins the arity, order and type class of `unnamed_group_title` across its four spellings: the
//! Kotlin `external fun`, the JNI export, the iOS `extern "C"` function and the two C headers. A
//! mismatch compiles on every platform and corrupts the call at runtime, so the source text is parsed.

/// The text between the first `(` after `anchor` and its matching `)`.
fn params_of(src: &str, anchor: &str) -> String {
    let at = src
        .find(anchor)
        .unwrap_or_else(|| panic!("{anchor} not found"));
    let rest = &src[at + anchor.len()..];
    let open = rest.find('(').expect("no parameter list");
    let mut depth = 0usize;
    for (i, c) in rest[open..].char_indices() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return rest[open + 1..open + i].to_string();
                }
            }
            _ => {}
        }
    }
    panic!("unbalanced parameter list after {anchor}");
}

/// Splits a parameter list on its top-level commas, dropping empties (a trailing comma).
fn split(list: &str) -> Vec<String> {
    list.split(',')
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect()
}

/// Maps one declared type, in any of the four languages, to a shared class.
fn class(ty: &str) -> &'static str {
    let ty = ty.trim();
    if ty.contains("JString") || ty == "String" || ty.contains("c_char") || ty.contains("char *") {
        "str"
    } else if matches!(ty, "Long" | "i64" | "int64_t") || ty.ends_with("jlong") {
        "i64"
    } else if matches!(ty, "Int" | "i32" | "int32_t") || ty.ends_with("jint") {
        "i32"
    } else {
        panic!("unmapped type {ty:?}");
    }
}

/// The classes of `list`, each parameter's type read after its `:` (Kotlin, Rust) or as its
/// leading words (C, where the last token is the name).
fn classes(list: &str, c_style: bool) -> Vec<&'static str> {
    split(list)
        .iter()
        .map(|p| {
            if c_style {
                let cut = p.rfind([' ', '*']).expect("c parameter");
                class(&p[..=cut])
            } else {
                class(p.split_once(':').expect("typed parameter").1)
            }
        })
        .collect()
}

const KOTLIN: &str = include_str!(
    "../../gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt"
);
const LIB: &str = include_str!("../lib.rs");
const IOS: &str = include_str!("ios_ffi.rs");
const NSE_H: &str = include_str!("../../gen/apple/canari_NSE/canari_mls_ffi.h");
const BRIDGE_H: &str = include_str!("../../gen/apple/Sources/canari/canari_rust_bridge.h");

/// The Kotlin `external fun`, as its parameter classes.
fn kotlin(src: &str) -> Vec<&'static str> {
    classes(
        &params_of(src, "external fun nativeUnnamedGroupTitle"),
        false,
    )
}

/// The JNI export's parameter classes, past its `env` and `_service` handles.
fn jni(src: &str) -> Vec<&'static str> {
    let list = params_of(
        src,
        "fn Java_fr_emse_canari_CanariFirebaseMessagingService_nativeUnnamedGroupTitle<",
    );
    // Past the `env` and `_service` handles, which Kotlin does not declare.
    let rest = split(&list)[2..].join(",");
    classes(&rest, false)
}

fn ios(src: &str) -> Vec<&'static str> {
    classes(
        &params_of(src, "fn canari_native_unnamed_group_title"),
        false,
    )
}

fn header(src: &str) -> Vec<&'static str> {
    classes(&params_of(src, "canari_native_unnamed_group_title"), true)
}

#[test]
fn the_group_title_call_has_one_shape_in_every_language() {
    let want = vec![
        "str", "str", "str", "str", "str", "str", "str", "i64", "i32",
    ];
    assert_eq!(kotlin(KOTLIN), want, "Kotlin external fun");
    assert_eq!(jni(LIB), want, "JNI export");
    assert_eq!(ios(IOS), want, "iOS extern C fn");
    assert_eq!(header(NSE_H), want, "canari_mls_ffi.h");
    assert_eq!(header(BRIDGE_H), want, "canari_rust_bridge.h");
}

/// The mutation proof: a side that gains or loses a parameter, or swaps two types, is read as a
/// different shape.
#[test]
fn a_changed_signature_is_detected() {
    let gained = BRIDGE_H.replace(
        "int32_t declared_kind);",
        "int32_t declared_kind, int32_t extra);",
    );
    assert_ne!(header(&gained).len(), 9);
    let lost = KOTLIN.replace(
        "serverAtMs: Long,\n        declaredKind: Int",
        "declaredKind: Int",
    );
    assert_ne!(kotlin(&lost).len(), 9);
    let swapped = IOS.replace(
        "server_at_ms: i64,\n    declared_kind: i32,",
        "server_at_ms: i32,\n    declared_kind: i64,",
    );
    assert_ne!(ios(&swapped), ios(IOS));
}

/// The salon-names call has one shape in Kotlin and in the JNI export (`nativeChannelNames`): four
/// strings. Parsed from source for the same reason as the group title above.
#[test]
fn the_channel_names_call_has_one_shape_in_kotlin_and_jni() {
    let want = vec!["str", "str", "str", "str"];
    assert_eq!(
        classes(&params_of(KOTLIN, "external fun nativeChannelNames"), false),
        want,
        "Kotlin external fun"
    );
    let list = params_of(
        LIB,
        "fn Java_fr_emse_canari_CanariFirebaseMessagingService_nativeChannelNames<",
    );
    assert_eq!(
        classes(&split(&list)[2..].join(","), false),
        want,
        "JNI export"
    );
}

/// The iOS spelling of the salon-names call: four strings in the extern "C" function and both
/// headers, as in Kotlin and JNI above.
#[test]
fn the_channel_names_call_has_one_shape_on_ios() {
    let want = vec!["str", "str", "str", "str"];
    assert_eq!(
        classes(&params_of(IOS, "fn canari_native_channel_names"), false),
        want,
        "iOS extern C fn"
    );
    assert_eq!(
        classes(&params_of(NSE_H, "canari_native_channel_names"), true),
        want,
        "canari_mls_ffi.h"
    );
    assert_eq!(
        classes(&params_of(BRIDGE_H, "canari_native_channel_names"), true),
        want,
        "canari_rust_bridge.h"
    );
}
