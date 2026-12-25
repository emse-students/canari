//! The marker strip of a message, for the native notification banner (`*bold*` -> `bold`).
//!
//! THE RUST HALF OF `frontend/src/lib/utils/chat/inlineFormat.ts` (`stripInlineFormat`): the bubble
//! draws `*bold*`, `_italic_`, `~strike~` and `` `code` `` typed by hand, and a banner shown while the
//! app is closed must read like the bubble and the open-app preview. The two implementations are held
//! to ONE list of cases, `libs/contracts/inline-format-strip.cases.json`, which both test suites read
//! and assert in full, so they cannot drift.
//!
//! Rules (see the TypeScript file for the reasoning): an opening marker follows the start or a
//! non-word character and precedes a non-space; a closing marker follows a non-space and precedes the
//! end or a non-word character; a span never crosses a newline; code is literal inside; a URL is
//! opaque (its `_` and `*` are never markers).

const LINK_PLACEHOLDER: char = '\u{FFFC}';
const MARKERS: [char; 4] = ['*', '_', '~', '`'];

fn is_word(c: Option<char>) -> bool {
    matches!(c, Some(c) if c.is_alphanumeric() || c == '_')
}

fn is_space(c: Option<char>) -> bool {
    c.map_or(true, char::is_whitespace)
}

/// Trailing punctuation pasted after a URL goes; a closing bracket goes only when unbalanced.
/// Mirrors `trimUrlTrailingPunctuation` in `messageDisplay.ts`.
fn trim_url(url: &[char]) -> usize {
    let mut end = url.len();
    loop {
        while end > 0 && matches!(url[end - 1], ',' | '.' | '!' | '?' | ';' | ':' | '>') {
            end -= 1;
        }
        let open = match end.checked_sub(1).map(|i| url[i]) {
            Some(')') => '(',
            Some(']') => '[',
            Some('}') => '{',
            _ => break,
        };
        let close = url[end - 1];
        let closes = url[..end].iter().filter(|&&c| c == close).count();
        let opens = url[..end].iter().filter(|&&c| c == open).count();
        if closes <= opens {
            break;
        }
        end -= 1;
        // A shed bracket may expose more punctuation: loop again, as the TypeScript does.
    }
    end
}

/// Replaces every `http(s)://` URL by one placeholder; returns the scan string and each URL's text.
fn mask_urls(text: &str) -> (Vec<char>, Vec<Option<String>>) {
    let chars: Vec<char> = text.chars().collect();
    let mut flat = Vec::with_capacity(chars.len());
    let mut raw: Vec<Option<String>> = Vec::with_capacity(chars.len());
    let mut i = 0;
    while i < chars.len() {
        if let Some(scheme) = url_scheme_len(&chars[i..]) {
            let mut stop = i + scheme;
            while stop < chars.len()
                && !chars[stop].is_whitespace()
                && !"<>\"'".contains(chars[stop])
            {
                stop += 1;
            }
            if stop > i + scheme {
                let keep = trim_url(&chars[i..stop]);
                flat.push(LINK_PLACEHOLDER);
                raw.push(Some(chars[i..i + keep].iter().collect()));
                i += keep;
                continue;
            }
        }
        flat.push(chars[i]);
        raw.push(None);
        i += 1;
    }
    (flat, raw)
}

/// Length of a leading `http://` or `https://` (any case), if the slice starts with one.
fn url_scheme_len(s: &[char]) -> Option<usize> {
    let head: String = s.iter().take(8).collect::<String>().to_ascii_lowercase();
    if head.starts_with("https://") {
        Some(8)
    } else if head.starts_with("http://") {
        Some(7)
    } else {
        None
    }
}

/// Where the span opened by the marker at `i` closes, if it opens one (`find_closer` in TypeScript).
fn find_closer(flat: &[char], i: usize, len: usize, end: usize) -> Option<usize> {
    let c = flat[i];
    let before = i.checked_sub(1).map(|k| flat[k]);
    if is_word(before) || before == Some(c) {
        return None;
    }
    let after = flat.get(i + len).copied();
    if i + len >= end || is_space(after) || after == Some(c) {
        return None;
    }
    let mut j = i + len + 1;
    while j + len <= end {
        let here = flat[j];
        if here == '\n' {
            return None;
        }
        if here == c && (len == 1 || flat.get(j + 1) == Some(&c)) {
            let prev = flat[j - 1];
            let next = flat.get(j + len).copied();
            if !(prev.is_whitespace() || prev == c || next == Some(c) || is_word(next)) {
                return Some(j);
            }
        }
        j += 1;
    }
    None
}

fn scan(
    flat: &[char],
    raw: &[Option<String>],
    start: usize,
    end: usize,
    in_code: bool,
    out: &mut String,
) {
    let mut i = start;
    while i < end {
        let c = flat[i];
        if !in_code && MARKERS.contains(&c) {
            let len = if c == '*' && flat.get(i + 1) == Some(&'*') {
                2
            } else {
                1
            };
            if let Some(close) = find_closer(flat, i, len, end) {
                scan(flat, raw, i + len, close, c == '`', out);
                i = close + len;
                continue;
            }
        }
        match &raw[i] {
            Some(url) => out.push_str(url),
            None => out.push(c),
        }
        i += 1;
    }
}

/// The message without its formatting markers. Text with no marker character comes back unchanged.
pub fn strip_inline_format(text: &str) -> String {
    if !text.contains(MARKERS) {
        return text.to_string();
    }
    let (flat, raw) = mask_urls(text);
    let mut out = String::with_capacity(text.len());
    scan(&flat, &raw, 0, flat.len(), false, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The cases the TypeScript strip is held to as well (`inlineFormat.test.ts`).
    #[test]
    fn every_shared_contract_case_strips_the_same() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../libs/contracts/inline-format-strip.cases.json"
        ))
        .unwrap();
        let cases = cases["cases"].as_array().unwrap();
        assert!(cases.len() >= 20, "the shared list shrank");
        for case in cases {
            let input = case["input"].as_str().unwrap();
            let want = case["output"].as_str().unwrap();
            assert_eq!(strip_inline_format(input), want, "input: {input:?}");
        }
    }

    #[test]
    fn a_typed_object_replacement_char_is_text() {
        assert_eq!(strip_inline_format("a\u{FFFC}*b*"), "a\u{FFFC}b");
    }
}
