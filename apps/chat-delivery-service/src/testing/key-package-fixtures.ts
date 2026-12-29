/**
 * Real KeyPackages minted by mls-core (fictional user "fx"), taken from `generate_key_package`,
 * `generate_last_resort_key_package` and `build_key_package_with(_, false)`, the pre-phase-1
 * builder. Regenerate them if the KeyPackage wire shape ever changes: the parser must keep reading
 * what the clients really publish. Shared by the delivery service's specs and
 * `tools/key-package-kind-census`.
 */

/** A current one-time package: lists the conversation-kind type. */
export const CURRENT =
  'AAEAASCvxxjXZYdt8bLqxsIDuDzrzz5SqhYISP5Kjn4s/q5zRyAKBBBfwjFQHzdX9XZ+Y0ELylQrPNREYvMTrVPOlKmVOyCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADAvHKAAIAAQEAAAAAay+mUAAAAABrnnJgAEBAcRaPtO15sKIkWUkntQCzV++KHzLcA7g5LFckC1i+/1I+XNiPHeB7U7RkhP3v5kNMAFj4zN8xflvyDGAysQcBBwBAQK1FrVKWefuudF3wH0M1vVYJmbQvd5xj2IASZfiEu/iaLQ3TL7UPBK9uRBXe/HumuKSdfw2O4MsgBjAB+xlNWw0=';

/** A current last-resort package: lists it. */
export const CURRENT_FALLBACK =
  'AAEAASBtK2sRw3XhYMKv8CpqE++C69Ed5rqCkDWLQh04h/Y3HiAr+a0h9Uq0CH6PrbDdTgLEvywdX6/r7tYe5Z5YqriJJiCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADBPHKAAoAAgABAQAAAABrL6ZQAAAAAGuecmAAQEDv3uyJpUAV00ojQgavkODAfyt1io310+8FuxAjkwBC+yD4caQCe3zb4zNzuZddYK3GiCymAA0rf2GpWmbgTgEPAwAKAEBAeusWxhaHmdlh3s2SM8Axc5NSvp2KNa/utRn+rBTWMKOzErkkAIFRhokXa+LhYYR0DlOwch0XVHPUZk+Ls+Y9CQ==';

/** A pre-phase-1 one-time package: lacks the type. */
export const LEGACY =
  'AAEAASDXPyUX+88+gE5mBheKifA0jYxWRtyZb2OclAQ2i7oSAyAWeQ7gazRbr3BFcbJq5oHZU+kKg6iKIiqhK0IlM4PACiCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADAAACAAEBAAAAAGsvplAAAAAAa55yYABAQKzvqGG6Pw56pL2/3BeYCXzvhP8FhEqTbbB1HR8HyLihT2oQf22c2hMKO+SXrA0WyLj+UHNjHMoCbXKw31SOfw4AQEBgsZLnKrUKnVS2MeP7RzpEBhQxfP3EW1hevZcqyBLPKSiBgueT2ANPWzaeiXPXH9mbROOS8GAVDD7kdzrK9u8O';

/** A pre-phase-1 last-resort package: lacks the type. */
export const LEGACY_FALLBACK =
  'AAEAASCUhss97NMkBZAxTZtSJYOEDiYUcmob0Xz9DhQOwAW7WSD8lZmb0HErRgfE0553mxP+AZaMOUrckEL0VPoZH+kEdiCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADAgAKAAIAAQEAAAAAay+mUAAAAABrnnJgAEBA0q2oQbx9MEPZKz7oHQVPb13AgCVgoDX5Pe4AdbqoH3z8NRPMz/0lx9RlUPmEVfxe3SBnM9OlLcltJYMMpkYRCwMACgBAQBI6vpCXea3T1FPNPLdfaJk5bvMo/sMgrSvWv91R4FVoE1cxXtpdezv+iHXMVql8a+38y9hN9nDjMByjUMhSCQ8=';
