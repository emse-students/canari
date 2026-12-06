### Fixed - the iOS tab bar no longer stays at four tabs, or falls back to the web bar, when the Mail tab appears during a cold start

The bar reads its places once per configuration and rebuilds from what it actually holds, so a Mail gate opening mid-configuration ends with five tabs ([mobile](docs/wiki/frontend/mobile.md#the-native-ios-tab-bar)).
