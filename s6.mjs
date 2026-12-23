import fs from 'node:fs';
function ed(f, fn) {
  const s = fs.readFileSync(f, 'utf8');
  const o = fn(s);
  if (o === s) throw new Error('nochange ' + f);
  fs.writeFileSync(f, o);
}
const cut = (s, a, b) => {
  const i = s.indexOf(a),
    j = s.indexOf(b, i);
  if (i < 0 || j < 0) throw new Error('cut ' + a.slice(0, 30));
  return s.slice(0, i) + s.slice(j);
};
ed('channels.controller.ts', (s) => {
  s = cut(
    s,
    '  /** Creates a new role in a workspace on behalf',
    '  /** Creates a new channel inside a workspace. */'
  );
  return s.replace('  type CreateRoleDto,\n', '');
});
ed('channel.service.ts', (s) => {
  s = cut(
    s,
    '  /**\n   * Creates a new workspace role. The actor manages',
    '  // ================= CHANNELS ================='
  );
  s = s.replace('  CreateRoleDto,\n', '');
  s = s.replace(
    '// ================= ROLES =================\n\n  // ================= CHANNELS',
    '// ================= CHANNELS'
  );
  s = s.replace(
    'custom role; `createRole` places every custom role just above the base role, so among those',
    'custom role; every custom role ranks just above the base role, so among those'
  );
  return s;
});
ed('channel.service.spec.ts', (s) =>
  s.replace(
    '(`createRole` places each just above the base role)',
    '(each ranks just above the base role)'
  )
);
ed('dto/channel.dto.ts', (s) =>
  s.replace(
    'export interface CreateRoleDto {\n  workspaceId: string;\n  name: string;\n  priority: number;\n  permissions: string[];\n}\n\n',
    ''
  )
);
ed('last-admin.integration.spec.ts', (s) =>
  cut(
    s,
    "  it('a role creation whose actor lost the right",
    "  it('an invite link asked before an erasure closed"
  )
);

ed('../request-body-leaves.baseline.json', (s) =>
  s.replace('    "ChannelsController.createRole",\n', '')
);
