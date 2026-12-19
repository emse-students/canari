## P2 - iOS: the header pill of a named group with a picture draws no picture

target: 1.12.1

Read on `1.11.2-alpha.1`, twice ([readings](../device-readings-1-11-2-alpha-1.md)): on iOS the header pill of a NAMED group that has a picture draws only the name. The same group's picture is drawn in the conversation list on iOS and in the pill on Android. It is not a regression of #4974 (the glass pill). Find why the pill of a named group skips the picture on iOS, and add the test that fails on it.
