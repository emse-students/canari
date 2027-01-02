import { readSentFrameIdentity } from './messaging.service';

/**
 * A receipt is keyed on (group, sender, device, messageId) and not on who the frame was addressed to.
 * An addressed frame re-sent under one id to another device would be answered as a repeat and dropped,
 * so it takes no receipt (and no lock: both read this one function).
 */
describe('an addressed frame takes no receipt', () => {
  const body = {
    groupId: 'group-1',
    senderId: 'alice',
    senderDeviceId: 'dev-a',
    messageId: 'msg-1',
    proto: 'AA==',
  };

  it('records a named frame sent to the whole group', () => {
    expect(readSentFrameIdentity(body, 'alice')).toEqual({
      groupId: 'group-1',
      senderId: 'alice',
      senderDeviceId: 'dev-a',
      messageId: 'msg-1',
    });
  });

  it('records nothing for the same id addressed to one device, then to another', () => {
    for (const recipientDevices of [['bob:dev-1'], ['bob:dev-2']]) {
      expect(readSentFrameIdentity({ ...body, recipientDevices }, 'alice')).toBeUndefined();
    }
  });
});
