/**
 * A synthetic serialized KeyPackage head whose leaf capabilities list exactly `extensionTypes`.
 *
 * The server reads only the clear prefix (`version || suite || init_key || leaf_node` up to the
 * capabilities' extension list, `utils/key-package-kind.ts`) and verifies nothing, so a unit test
 * can state the one fact the filter judges without minting a real package; the REAL legacy package
 * (`ALICE_KEY_PACKAGE`) is the witness that the layout is the wire's.
 */
export function keyPackageListing(extensionTypes: number[]): string {
  const opaque = (b: Buffer) => Buffer.concat([Buffer.from([b.length]), b]);
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n);
    return b;
  };
  const types = Buffer.concat(extensionTypes.map(u16));
  const bytes = Buffer.concat([
    u16(1),
    u16(1),
    opaque(Buffer.alloc(32, 1)),
    opaque(Buffer.alloc(32, 2)),
    opaque(Buffer.alloc(32, 3)),
    u16(1),
    opaque(Buffer.from('user:device')),
    opaque(u16(1)),
    opaque(u16(1)),
    opaque(types),
  ]);
  return bytes.toString('base64');
}
