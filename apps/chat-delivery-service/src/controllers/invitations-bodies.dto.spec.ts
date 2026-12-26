import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  CreateGroupInviteBodyDto,
  ForceLeaveBodyDto,
  KickStaleDeviceBodyDto,
  ReportSkippedKeyPackagesBodyDto,
  SKIPPED_REPORT_BODY_MAX,
  UpdateInvitationStatusBodyDto,
} from './invitations-bodies.dto';

const refused = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(BadRequestException);

describe('invitations request bodies', () => {
  it('createGroupInvite accepts {} and a lifetime, refuses a stray key', async () => {
    await expect(parseBody(CreateGroupInviteBodyDto, {})).resolves.toBeDefined();
    const ok = await parseBody(CreateGroupInviteBodyDto, {
      expiresAt: '2027-01-01T00:00:00Z',
      maxUses: 5,
    });
    expect(ok.maxUses).toBe(5);
    await refused(parseBody(CreateGroupInviteBodyDto, { maxUses: 1, extra: true }));
  });

  it('updateInvitationStatus accepts the client shape, refuses a stray key', async () => {
    const ok = await parseBody(UpdateInvitationStatusBodyDto, {
      deviceId: 'd',
      userId: 'u',
      groupId: 'g',
      status: 'active',
      seatStamp: 's',
    });
    expect(ok.status).toBe('active');
    await refused(parseBody(UpdateInvitationStatusBodyDto, { status: 'active', role: 'admin' }));
    await refused(parseBody(UpdateInvitationStatusBodyDto, { deviceId: 'x'.repeat(1025) }));
  });

  it('reportSkippedKeyPackages accepts entries, refuses strays and an oversized list', async () => {
    const ok = await parseBody(ReportSkippedKeyPackagesBodyDto, {
      groupId: 'g',
      skipped: [{ deviceId: 'd', reason: 'expired' }],
    });
    expect(ok.skipped).toHaveLength(1);
    await refused(parseBody(ReportSkippedKeyPackagesBodyDto, { groupId: 'g', extra: 1 }));
    await refused(
      parseBody(ReportSkippedKeyPackagesBodyDto, { skipped: [{ deviceId: 'd', extra: 1 }] })
    );
    await refused(
      parseBody(ReportSkippedKeyPackagesBodyDto, {
        skipped: Array.from({ length: SKIPPED_REPORT_BODY_MAX + 1 }, () => ({})),
      })
    );
  });

  it('kickStaleDevice accepts the client shape, refuses a stray key', async () => {
    await expect(
      parseBody(KickStaleDeviceBodyDto, { deviceId: 'd', userId: 'u', groupId: 'g' })
    ).resolves.toBeDefined();
    await refused(parseBody(KickStaleDeviceBodyDto, { deviceId: 'd', extra: 1 }));
  });

  it('forceLeave accepts a deviceId, refuses a stray key', async () => {
    await expect(parseBody(ForceLeaveBodyDto, { deviceId: 'd' })).resolves.toBeDefined();
    await refused(parseBody(ForceLeaveBodyDto, { deviceId: 'd', userId: 'someone-else' }));
  });
});
