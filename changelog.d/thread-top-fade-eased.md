### Fixed - the conversation fades out under the header without a visible edge

On the phone apps, a dark image scrolling under the floating header still showed a hard edge below the status bar: the thread's top clip met a linear fade. The fade is now an eased ramp that stays near-transparent at the clip.

See [mobile](docs/wiki/frontend/mobile.md).
