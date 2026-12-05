const test = require('node:test');
const assert = require('node:assert/strict');
process.env.FORMS_WEBHOOK_SECRET = 'test-secret-for-webhooks';
const forms = require('../src/services/zohoForms.service');

const EVENT_ID = '3f1c8f8e-2b7a-4c1e-9d2a-1a2b3c4d5e6f';

test('webhook tokens are per event and verified in constant time', () => {
  const token = forms.webhookToken(EVENT_ID);
  assert.equal(token.length, 32);
  assert.equal(forms.isValidWebhookToken(EVENT_ID, token), true);
  assert.equal(forms.isValidWebhookToken(EVENT_ID, token.replace(/.$/, token.endsWith('a') ? 'b' : 'a')), false);
  assert.equal(forms.isValidWebhookToken('00000000-0000-4000-8000-000000000000', token), false);
  assert.equal(forms.isValidWebhookToken(EVENT_ID, ''), false);
});

test('flattenEntry handles Zoho name objects, nested address, arrays and wrappers', () => {
  const entry = forms.flattenEntry({
    data: {
      Name: { first_name: 'Ada', last_name: 'Lovelace' },
      Email: 'Ada@Example.com',
      Address: { City: 'Lucknow', Country: 'India' },
      Interests: ['AI', 'Design'],
      Phone: 9876543210,
    },
  });
  assert.deepEqual(entry, {
    Name: 'Ada Lovelace',
    Email: 'Ada@Example.com',
    'Address City': 'Lucknow',
    'Address Country': 'India',
    Interests: 'AI, Design',
    Phone: '9876543210',
  });
  assert.deepEqual(forms.flattenEntry({ payload: '{"Email":"a@b.co"}' }), { Email: 'a@b.co' });
});

test('extractGuest finds name/email under common labels and dedupe keys prefer entry id', () => {
  assert.deepEqual(forms.extractGuest({ 'Full Name': 'Grace Hopper', 'Email Address': 'GRACE@example.com' }), { name: 'Grace Hopper', email: 'grace@example.com' });
  assert.deepEqual(forms.extractGuest({ 'First Name': 'Alan', 'Last Name': 'Turing', 'E-mail': 'alan@example.com' }), { name: 'Alan Turing', email: 'alan@example.com' });
  assert.equal(forms.extractGuest({ Organisation: 'ACME', Email: 'not-an-email' }), null);

  const guest = { name: 'Grace', email: 'grace@example.com' };
  assert.equal(forms.entryExternalId({ 'Entry Id': '123', Email: 'grace@example.com' }, guest), 'id:123');
  assert.equal(forms.entryExternalId({ Email: 'grace@example.com' }, guest), 'email:grace@example.com');
  assert.match(forms.entryExternalId({ Feedback: 'Great' }, null), /^hash:[0-9a-f]{64}$/);
});
