import test from 'node:test';
import assert from 'node:assert/strict';
import { amount, analyzeLeadershipData, filterLeadershipData } from './leadershipAnalytics.js';

const registrations = [
  {
    'Full Name': 'Asha Sharma',
    'Email Address': 'asha@example.com',
    'Phone Number': '+91 98765 43210',
    'Organisation Name': 'North School',
    Designation: 'Principal',
    City: 'Delhi',
    'Added Time': '2026-12-01 10:00:00',
    'Registration Fees': '₹1,000',
    'Discounted Registration Fee': '₹800',
    'Payment Amount': '₹800',
    'Payment Status': 'Completed',
    'Need Accommodation': 'Yes',
    'Coupon Code': 'EARLY',
  },
  {
    'Full Name': 'Ravi Singh',
    'Email Address': 'ravi@example.com',
    'Organisation Name': 'South School',
    Designation: 'Teacher',
    'Registration Fees': '1000',
    'Payment Amount': '0',
    'Payment Status': 'Pending',
  },
  {
    'Full Name': 'Voided Person',
    'Email Address': 'void@example.com',
    'Registration Fees': '500',
    'Payment Amount': '0',
    'Payment Status': 'Voided',
    'Discount': '250',
  },
  {
    'Full Name': 'Failed Person',
    'Email Address': 'failed@example.com',
    'Registration Fees': '700',
    'Payment Amount': '100',
    'Payment Status': 'Failed',
    'Discount': '100',
  },
];

const checkIns = [
  {
    Name: 'Asha Sharma',
    'Email Address': 'asha@example.com',
    'Registration For': 'Day 1',
    'Verified By': 'Staff A',
    'Welcome Kit Given': 'Yes',
  },
];

test('parses INR amounts and leaves missing or malformed values unknown', () => {
  assert.equal(amount('₹1,250.50'), 1250.5);
  assert.equal(amount('(₹1,250)'), -1250);
  assert.equal(amount(''), null);
  assert.equal(amount('unknown'), null);
});

test('deduplicates registrations and excludes failed/voided payments from financial totals', () => {
  const analysis = analyzeLeadershipData([...registrations, { ...registrations[0], 'Full Name': 'Duplicate' }], checkIns);
  assert.equal(analysis.summary.totalRegistrations, 4);
  assert.equal(analysis.summary.duplicateRegistrations, 1);
  assert.equal(analysis.payments.expectedRevenue, 1800);
  assert.equal(analysis.payments.actualCollected, 800);
  assert.equal(analysis.payments.outstanding, 1000);
  assert.equal(analysis.payments.totalDiscount, 200);
  assert.equal(analysis.payments.mismatches.length, 0);
  assert.equal(analysis.payments.zeroPayment.length, 1);
  assert.equal(analysis.registrations.find((row) => row.paymentStatus === 'voided').outstanding, null);
  assert.equal(analysis.registrations.find((row) => row.paymentStatus === 'failed').outstanding, null);
  assert.equal(analysis.registrations.find((row) => row.paymentStatus === 'failed').reconciliation, 'excluded');
});

test('matches check-ins by email and keeps organization/designation summaries independent', () => {
  const analysis = analyzeLeadershipData(registrations, checkIns);
  assert.equal(analysis.summary.registeredAttended, 1);
  assert.equal(analysis.checkIns[0].matchMethod, 'email');
  assert.equal(analysis.orgGroups.find((group) => group.label === 'North School').attendees, 1);
  assert.equal(analysis.designationGroups.find((group) => group.label === 'Teacher').attendees, 0);
  assert.equal(analysis.byDayRows[0].registered, 1);
});

test('uses name fallback only when the best match is sufficiently distinct', () => {
  const unique = analyzeLeadershipData([registrations[0]], [{ Name: 'Asha Sharma' }]);
  assert.equal(unique.checkIns[0].matchMethod, 'name');
  const ambiguous = analyzeLeadershipData([
    registrations[0],
    { ...registrations[0], 'Email Address': 'asha2@example.com' },
  ], [{ Name: 'Asha Sharma' }]);
  assert.equal(ambiguous.checkIns[0].matchMethod, 'unmatched');
});

test('filters by registration date without retaining rows whose date is unknown', () => {
  const analysis = analyzeLeadershipData([
    registrations[0],
    { ...registrations[1], 'Added Time': '' },
  ], []);
  const filtered = filterLeadershipData(analysis, {
    organization: 'all',
    designation: 'all',
    city: 'all',
    paymentStatus: 'all',
    paymentMode: 'all',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    day: 'all',
  });
  assert.equal(filtered.summary.totalRegistrations, 1);
});

test('flags completed payments above the expected payable amount as overpaid', () => {
  const analysis = analyzeLeadershipData([{
    'Full Name': 'Overpaid Person',
    'Email Address': 'overpaid@example.com',
    'Registration Fees': '100',
    'Payment Amount': '125',
    'Payment Status': 'Completed',
  }], []);
  assert.equal(analysis.payments.overpaid.length, 1);
  assert.equal(analysis.payments.overpaid[0].outstanding, 0);
});

test('does not count a negative completed amount as collected and flags it for review', () => {
  const analysis = analyzeLeadershipData([{
    'Full Name': 'Refund Review',
    'Email Address': 'refund@example.com',
    'Registration Fees': '100',
    'Payment Amount': '-10',
    'Payment Status': 'Completed',
  }], []);
  assert.equal(analysis.payments.actualCollected, 0);
  assert.equal(analysis.payments.mismatches.length, 1);
  assert.equal(analysis.payments.outstanding, 100);
});
