import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseWakeDeviceReport,
  WAKE_DEVICE_OUTCOMES,
  WAKE_DEVICE_REPORT_HEADER,
} from './wake-device-report';
import { PushDeliveryTally } from './push-delivery-records';

describe('the wake device report', () => {
  it('reads the same header and tokens as the contract the device spec reads', () => {
    const contract = JSON.parse(
      readFileSync(
        join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'wake-device-report.json'),
        'utf8'
      )
    ) as { header: string; tokens: string[] };
    expect(WAKE_DEVICE_REPORT_HEADER).toBe(contract.header.toLowerCase());
    expect([...WAKE_DEVICE_OUTCOMES].sort()).toEqual([...contract.tokens].sort());
  });

  it('accepts the cap of 1000 per token and drops anything above it', () => {
    expect(parseWakeDeviceReport('received=1000')).toEqual({
      counts: [{ outcome: 'received', n: 1000 }],
      dropped: 0,
    });
    expect(parseWakeDeviceReport('received=1001')).toEqual({ counts: [], dropped: 1 });
  });

  it('parses counts and drops what is not a count', () => {
    expect(parseWakeDeviceReport('held=1,received=3')).toEqual({
      counts: [
        { outcome: 'held', n: 1 },
        { outcome: 'received', n: 3 },
      ],
      dropped: 0,
    });
    const bad = parseWakeDeviceReport(
      'received=0,bogus=2,held=x,held=1,held=2,failed=999999,a=b=c'
    );
    expect(bad.counts).toEqual([{ outcome: 'held', n: 1 }]);
    expect(bad.dropped).toBe(6);
  });

  it('reads nothing from an absent or oversized header', () => {
    expect(parseWakeDeviceReport(undefined)).toEqual({ counts: [], dropped: 0 });
    expect(parseWakeDeviceReport('received=1,'.repeat(40)).counts).toEqual([]);
  });

  it('adds n to the tally, once per outcome', () => {
    const tally = new PushDeliveryTally('wake_device');
    tally.deviceReported('android', 'received', 'message/visible', 3);
    tally.deviceReported('android', 'received', 'message/visible', 2);
    tally.deviceReported('android', 'held', 'message/visible', 0);
    expect(tally.rows()).toEqual([
      { platform: 'android', outcome: 'received', code: 'message/visible', count: 5 },
    ]);
  });
});
