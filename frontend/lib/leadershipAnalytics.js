const normalize = (value) => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
const text = (value) => (value === null || value === undefined ? '' : String(value).trim());
const emailKey = (value) => text(value).toLowerCase();
const phoneKey = (value) => {
  const digits = text(value).replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
};

function field(row, aliases) {
  const entries = Object.entries(row || {});
  const normalizedAliases = aliases.map(normalize);
  for (const alias of normalizedAliases) {
    const match = entries.find(([key]) => normalize(key) === alias);
    if (match) return match[1];
  }
  for (const alias of normalizedAliases) {
    const match = entries.find(([key]) => normalize(key).endsWith(alias));
    if (match) return match[1];
  }
  return '';
}

function amount(value) {
  const original = text(value);
  if (!original || /^(n\/?a|none|nil|—|-)$/.test(original.toLowerCase())) return null;
  const negative = /^\s*\(.*\)\s*$/.test(original);
  const cleaned = original.replace(/[₹,\s]/g, '').replace(/\b(?:rs\.?|inr)\b/gi, '').replace(/[()]/g, '');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned) * (negative ? -1 : 1);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateKey(value) {
  const raw = text(value);
  if (!raw) return '';
  const iso = raw.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const dmy = raw.match(/\b(\d{1,2})[-\s/]([A-Za-z]{3,})[-\s/](20\d{2})\b/);
  if (dmy) {
    const month = new Date(`${dmy[2]} 1, 2000`).getMonth() + 1;
    if (month >= 1 && month <= 12) return `${dmy[3]}-${String(month).padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? '' : `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

function eventDay(record) {
  const registrationFor = normalize(field(record, ['Registration For', 'Event Day', 'Visit Day']));
  if (registrationFor.includes('schoolvisit')) return 1;
  if (registrationFor.includes('ayodhya')) return 4;
  const dayMatch = registrationFor.match(/day([1-4])/);
  if (dayMatch) return Number(dayMatch[1]);
  const date = dateKey(field(record, ['Added Time', 'Added At', 'Check In Time', 'Date']));
  const dayByDate = {
    '2026-12-03': 1,
    '2026-12-04': 2,
    '2026-12-05': 3,
    '2026-12-06': 4,
  };
  return dayByDate[date] || null;
}

function statusCategory(value) {
  const status = normalize(value);
  if (!status) return 'not recorded';
  if (status.includes('void')) return 'voided';
  if (status.includes('fail') || status.includes('declin')) return 'failed';
  if (status.includes('pending')) return 'pending';
  if (status.includes('processingnotneeded') || status.includes('notrequired')) return 'processing not needed';
  if (['complete', 'completed', 'paid', 'success', 'successful', 'approved'].includes(status)) return 'completed';
  return 'other';
}

function standardizedLabel(value) {
  return text(value).replace(/\s+/g, ' ');
}

function normalizeRegistration(row, index) {
  const email = text(field(row, ['Email', 'Email Address', 'E-mail']));
  const phone = text(field(row, ['Phone', 'Mobile', 'Phone Number', 'Contact Number']));
  const name = standardizedLabel(field(row, ['Name', 'Full Name', 'Registrant Name']));
  const registrationFee = amount(field(row, ['Registration Fees', 'Registration Fee']));
  const totalFee = amount(field(row, ['Total Fee']));
  const discountedFee = amount(field(row, ['Discounted Registration Fee', 'Discounted Fee']));
  const paymentAmount = amount(field(row, ['Payment Amount', 'Amount Paid']));
  const statusRaw = text(field(row, ['Payment Status']));
  const paymentStatus = statusCategory(statusRaw);
  // Total Fee is the form's own amount due (discounted fee + accommodation when charged), so it wins.
  const expectedPayable = totalFee ?? discountedFee ?? registrationFee;
  const rawDiscount = amount(field(row, ['Discount', 'Discount Amount']));
  const feeBeforeDiscount = registrationFee ?? totalFee;
  const discount = rawDiscount ?? (feeBeforeDiscount !== null && discountedFee !== null
    ? Math.max(feeBeforeDiscount - discountedFee, 0)
    : null);
  const financiallyEligible = paymentStatus !== 'voided' && paymentStatus !== 'failed';
  const collected = financiallyEligible && paymentStatus === 'completed' && paymentAmount !== null && paymentAmount > 0
    ? paymentAmount
    : 0;
  const outstanding = !financiallyEligible || expectedPayable === null ? null : Math.max(expectedPayable - collected, 0);
  const reconciliation = !financiallyEligible
    ? 'excluded'
    : expectedPayable !== null && collected > expectedPayable
      ? 'overpaid'
      : expectedPayable !== null && expectedPayable > 0 && collected >= expectedPayable
        ? 'fully paid'
        : collected > 0 && (expectedPayable === null || collected < expectedPayable)
          ? 'partially paid'
          : outstanding > 0
            ? 'outstanding'
            : expectedPayable === 0
              ? 'zero payable'
              : 'not reconciled';
  const identity = emailKey(email) || phoneKey(phone) || text(field(row, ['ID', 'Record ID', 'Entry ID'])) || `row-${index + 1}`;
  return {
    id: `registration-${index + 1}`,
    raw: row,
    identity,
    name,
    email,
    emailKey: emailKey(email),
    phone,
    phoneKey: phoneKey(phone),
    organization: standardizedLabel(field(row, ['Organisation Name', 'Organization Name', 'Organisation', 'Organization'])) || '(not recorded)',
    designation: standardizedLabel(field(row, ['Designation', 'Job Title'])) || '(not recorded)',
    city: standardizedLabel(field(row, ['City', 'Address City'])) || '(not recorded)',
    state: standardizedLabel(field(row, ['State', 'Region', 'Address State'])) || '(not recorded)',
    country: standardizedLabel(field(row, ['Country', 'Address Country'])) || '(not recorded)',
    accommodation: text(field(row, ['Need Accommodation', 'Accommodation Required'])),
    coupon: standardizedLabel(field(row, ['Coupon Code'])) || '(no coupon)',
    paymentMode: standardizedLabel(field(row, ['Payment Mode'])) || '(not recorded)',
    paymentStatusRaw: statusRaw || '(not recorded)',
    paymentStatus,
    paymentAmount,
    registrationFee,
    totalFee,
    discountedFee,
    discount,
    expectedPayable: financiallyEligible ? expectedPayable : null,
    collected,
    outstanding,
    registrationDate: dateKey(field(row, ['Added Time', 'Added At', 'Registration Date'])),
    expectedSource: totalFee !== null ? 'Total Fee' : discountedFee !== null ? 'Discounted Registration Fee' : registrationFee !== null ? 'Registration Fees' : 'missing',
    zeroPayment: paymentAmount === 0,
    reconciliation,
  };
}

function normalizeCheckIn(row, index) {
  const email = text(field(row, ['Email', 'Email Address', 'E-mail']));
  const phone = text(field(row, ['Phone', 'Mobile', 'Phone Number', 'Contact Number']));
  return {
    id: `checkin-${index + 1}`,
    raw: row,
    name: standardizedLabel(field(row, ['Name', 'Full Name', 'Visitor Name'])),
    email,
    emailKey: emailKey(email),
    phone,
    phoneKey: phoneKey(phone),
    day: eventDay(row),
    addedTime: text(field(row, ['Added Time', 'Added At', 'Check In Time'])),
    verifiedBy: standardizedLabel(field(row, ['Verified By', 'Verified By Name'])) || '(not recorded)',
    welcomeKit: text(field(row, ['Welcome Kit Given', 'Welcome Kit'])),
    organization: standardizedLabel(field(row, ['Organisation Name', 'Organization Name', 'Organisation', 'Organization'])) || '(not recorded)',
    designation: standardizedLabel(field(row, ['Designation', 'Job Title'])) || '(not recorded)',
    city: standardizedLabel(field(row, ['City', 'Address City'])) || '(not recorded)',
    state: standardizedLabel(field(row, ['State', 'Region', 'Address State'])) || '(not recorded)',
    country: standardizedLabel(field(row, ['Country', 'Address Country'])) || '(not recorded)',
    registrationFor: text(field(row, ['Registration For', 'Event Day', 'Visit Day'])),
  };
}

function editDistance(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[right.length];
}

function nameSimilarity(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return 0;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

function groupBy(rows, key, value = () => 1) {
  const groups = new Map();
  for (const row of rows) {
    const label = row[key] || '(not recorded)';
    const group = groups.get(label) || { label, count: 0, revenue: 0, attendees: 0, absent: 0 };
    group.count += 1;
    group.revenue += value(row);
    groups.set(label, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function groupByAttendance(rows, key, attendedIds) {
  const groups = new Map();
  for (const row of rows) {
    const label = row[key] || '(not recorded)';
    const group = groups.get(label) || { label, count: 0, revenue: 0, attendees: 0, absent: 0 };
    group.count += 1;
    group.revenue += row.collected;
    if (attendedIds.has(row.id)) group.attendees += 1;
    groups.set(label, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    absent: group.count - group.attendees,
    attendanceRate: group.count ? group.attendees / group.count : null,
    averagePayment: group.count ? group.revenue / group.count : null,
  })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function parseYesNo(value) {
  const normalized = normalize(value);
  if (['yes', 'y', 'true', '1', 'given'].includes(normalized)) return true;
  if (['no', 'n', 'false', '0', 'notgiven'].includes(normalized)) return false;
  return null;
}

function dedupeRegistrations(rows) {
  const seen = new Map();
  const unique = [];
  const duplicates = [];
  for (const row of rows) {
    const key = row.emailKey ? `email:${row.emailKey}`
      : row.phoneKey ? `phone:${row.phoneKey}`
        : `row:${row.id}`;
    if (seen.has(key)) {
      duplicates.push({ ...row, duplicateOf: seen.get(key).id });
      continue;
    }
    row.identity = key;
    seen.set(key, row);
    unique.push(row);
  }
  return { unique, duplicates };
}

function matchCheckIns(registrations, checkIns) {
  const uniqueIndex = (key) => {
    const groups = new Map();
    for (const row of registrations.filter((item) => item[key])) {
      const current = groups.get(row[key]) || { row, count: 0 };
      current.count += 1;
      groups.set(row[key], current);
    }
    return new Map([...groups].filter(([, group]) => group.count === 1).map(([value, group]) => [value, group.row]));
  };
  const byEmail = uniqueIndex('emailKey');
  const byPhone = uniqueIndex('phoneKey');
  const named = registrations.filter((row) => normalize(row.name));
  const namedByInitial = new Map();
  for (const row of named) {
    const key = normalize(row.name)[0];
    namedByInitial.set(key, [...(namedByInitial.get(key) || []), row]);
  }
  const fuzzyMatches = [];

  const matched = checkIns.map((checkIn) => {
    const emailMatch = checkIn.emailKey ? byEmail.get(checkIn.emailKey) : null;
    const phoneMatch = checkIn.phoneKey ? byPhone.get(checkIn.phoneKey) : null;
    if (emailMatch) return { ...checkIn, registrationId: emailMatch.id, matchMethod: 'email' };
    if (phoneMatch) return { ...checkIn, registrationId: phoneMatch.id, matchMethod: 'phone' };
    const nameKey = normalize(checkIn.name);
    const candidates = nameKey.length <= 120 ? (namedByInitial.get(nameKey[0]) || [])
      .filter((registration) => Math.abs(normalize(registration.name).length - nameKey.length) <= 2) : [];
    if (!candidates.length || candidates.length > 1000) {
      return { ...checkIn, registrationId: null, matchMethod: 'unmatched' };
    }
    const ranked = candidates.map((registration) => ({
      registration,
      score: nameSimilarity(checkIn.name, registration.name),
    })).sort((a, b) => b.score - a.score);
    if (ranked[0]?.score >= 0.92 && (ranked.length === 1 || ranked[0].score - ranked[1].score >= 0.05)) {
      fuzzyMatches.push({ checkInId: checkIn.id, registrationId: ranked[0].registration.id, score: ranked[0].score });
      return { ...checkIn, registrationId: ranked[0].registration.id, matchMethod: 'name' };
    }
    return { ...checkIn, registrationId: null, matchMethod: 'unmatched' };
  });

  const visitors = new Map();
  for (const checkIn of matched) {
    const visitorKey = checkIn.registrationId || (checkIn.emailKey ? `email:${checkIn.emailKey}`
      : checkIn.phoneKey ? `phone:${checkIn.phoneKey}`
        : normalize(checkIn.name) ? `name:${normalize(checkIn.name)}` : checkIn.id);
    const visitor = visitors.get(visitorKey) || {
      id: visitorKey,
      registrationId: checkIn.registrationId,
      name: checkIn.name,
      email: checkIn.email,
      phone: checkIn.phone,
      days: new Set(),
      records: [],
    };
    if (checkIn.day) visitor.days.add(checkIn.day);
    visitor.records.push(checkIn);
    visitors.set(visitorKey, visitor);
  }

  return {
    matched,
    visitors: [...visitors.values()].map((visitor) => ({ ...visitor, days: [...visitor.days].sort() })),
    fuzzyMatches,
  };
}

export function analyzeLeadershipData(registrationRows = [], checkInRows = []) {
  const parsedRegistrations = registrationRows.map(normalizeRegistration);
  const { unique: registrations, duplicates } = dedupeRegistrations(parsedRegistrations);
  const checkIns = checkInRows.map(normalizeCheckIn);
  const matchedCheckIns = matchCheckIns(registrations, checkIns);
  const registeredAttendeeIds = new Set(
    matchedCheckIns.visitors.filter((visitor) => visitor.registrationId).map((visitor) => visitor.registrationId)
  );
  const attendees = registrations.filter((row) => registeredAttendeeIds.has(row.id));
  const absent = registrations.filter((row) => !registeredAttendeeIds.has(row.id));
  const attendeesByDay = new Map([1, 2, 3, 4].map((day) => [day, new Set()]));
  for (const visitor of matchedCheckIns.visitors) {
    if (visitor.registrationId) {
      for (const day of visitor.days) attendeesByDay.get(day)?.add(visitor.registrationId);
    }
  }
  const dayVisitors = [1, 2, 3, 4].map((day) => ({
    day,
    visitors: matchedCheckIns.visitors.filter((visitor) => visitor.days.includes(day)),
    count: matchedCheckIns.visitors.filter((visitor) => visitor.days.includes(day)).length,
  }));
  const statuses = ['completed', 'pending', 'voided', 'failed', 'processing not needed', 'other', 'not recorded'];
  const statusGroups = statuses.map((status) => {
    const members = registrations.filter((row) => row.paymentStatus === status);
    return { label: status, count: members.length, revenue: members.reduce((sum, row) => sum + row.collected, 0) };
  }).filter((group) => group.count);

  const orgGroups = groupByAttendance(registrations, 'organization', registeredAttendeeIds);
  const designationGroups = groupByAttendance(registrations, 'designation', registeredAttendeeIds);

  const accommodationYes = registrations.filter((row) => parseYesNo(row.accommodation) === true);
  const accommodationNo = registrations.filter((row) => parseYesNo(row.accommodation) === false);
  const kitsGiven = checkIns.filter((row) => parseYesNo(row.welcomeKit) === true).length;
  const kitsNotGiven = checkIns.filter((row) => parseYesNo(row.welcomeKit) === false).length;
  const knownKitStatuses = kitsGiven + kitsNotGiven;
  const couponMap = new Map();
  for (const row of registrations.filter((registration) => registration.coupon !== '(no coupon)')) {
    const group = couponMap.get(row.coupon) || { label: row.coupon, count: 0, revenue: 0, completed: 0, discount: 0 };
    group.count += 1;
    group.revenue += row.collected;
    if (row.paymentStatus === 'completed') group.completed += 1;
    if (row.paymentStatus !== 'voided' && row.paymentStatus !== 'failed') group.discount += row.discount || 0;
    couponMap.set(row.coupon, group);
  }
  const coupons = [...couponMap.values()]
    .map((group) => ({ ...group, completionRate: group.count ? group.completed / group.count : null }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const registrationDates = groupBy(registrations.filter((row) => row.registrationDate), 'registrationDate', (row) => row.collected)
    .sort((a, b) => a.label.localeCompare(b.label));
  const paymentModes = groupBy(registrations.filter((row) => row.paymentStatus === 'completed'), 'paymentMode', (row) => row.collected);
  const regions = {
    cities: groupBy(registrations, 'city'),
    states: groupBy(registrations, 'state'),
    countries: groupBy(registrations, 'country'),
  };
  const staff = groupBy(checkIns, 'verifiedBy');
  const welcomeKitStatus = {
    given: kitsGiven,
    notGiven: kitsNotGiven,
    unknown: checkIns.length - kitsGiven - kitsNotGiven,
  };
  const expectedRows = registrations.filter((row) => row.expectedPayable !== null);
  const paidRegistrations = registrations.filter((row) => row.paymentStatus === 'completed');
  const totalCollected = registrations.reduce((sum, row) => sum + row.collected, 0);
  const expectedRevenue = expectedRows.reduce((sum, row) => sum + row.expectedPayable, 0);
  const outstanding = expectedRows.reduce((sum, row) => sum + (row.outstanding || 0), 0);
  const eligibleRegistrations = registrations.filter((row) => row.paymentStatus !== 'voided' && row.paymentStatus !== 'failed');
  const totalDiscount = eligibleRegistrations.reduce((sum, row) => sum + (row.discount || 0), 0);
  const byDayRows = dayVisitors.map(({ day, visitors }) => ({
    day,
    registered: attendeesByDay.get(day).size,
    total: visitors.length,
    unregistered: visitors.filter((visitor) => !visitor.registrationId).length,
  }));
  const verifiedByStaff = staff.map((group) => ({
    ...group,
    kitsGiven: checkIns.filter((row) => row.verifiedBy === group.label && parseYesNo(row.welcomeKit) === true).length,
  }));

  return {
    registrationRows,
    checkInRows,
    registrations,
    registrationDuplicates: duplicates,
    checkIns: matchedCheckIns.matched,
    visitors: matchedCheckIns.visitors,
    fuzzyMatches: matchedCheckIns.fuzzyMatches,
    attendees,
    absent,
    unregisteredVisitors: matchedCheckIns.visitors.filter((visitor) => !visitor.registrationId),
    dayVisitors,
    byDayRows,
    orgGroups,
    designationGroups,
    coupons,
    statusGroups,
    paymentModes,
    registrationDates,
    regions,
    staff: verifiedByStaff,
    welcomeKitStatus,
    accommodation: {
      yes: accommodationYes,
      no: accommodationNo,
      unknown: registrations.length - accommodationYes.length - accommodationNo.length,
      byOrganization: groupBy(accommodationYes, 'organization'),
      byCity: groupBy(accommodationYes, 'city'),
      byDesignation: groupBy(accommodationYes, 'designation'),
    },
    payments: {
      expectedRevenue,
      expectedRows: expectedRows.length,
      actualCollected: totalCollected,
      outstanding,
      totalDiscount,
      averagePaymentPerRegistration: eligibleRegistrations.length ? totalCollected / eligibleRegistrations.length : 0,
      averageExpectedFee: expectedRows.length ? expectedRevenue / expectedRows.length : 0,
      completed: paidRegistrations.length,
      voided: registrations.filter((row) => row.paymentStatus === 'voided').length,
      failed: registrations.filter((row) => row.paymentStatus === 'failed').length,
      zeroPayment: eligibleRegistrations.filter((row) => row.zeroPayment),
      fullyPaid: registrations.filter((row) => row.reconciliation === 'fully paid'),
      partiallyPaid: registrations.filter((row) => row.reconciliation === 'partially paid'),
      overpaid: registrations.filter((row) => row.reconciliation === 'overpaid'),
      outstandingRows: registrations.filter((row) => row.outstanding > 0),
      mismatches: eligibleRegistrations.filter((row) => (
        row.paymentStatus !== 'completed' && row.paymentAmount > 0
      ) || (
        row.paymentStatus === 'completed' && (row.paymentAmount === null || row.paymentAmount < 0)
      )),
      transactionDataLimitation: 'The available source is one record per registration; separate transaction attempts cannot be reconciled unless Zoho provides them as distinct records.',
    },
    summary: {
      totalRegistrations: registrations.length,
      rawRegistrations: registrationRows.length,
      duplicateRegistrations: duplicates.length,
      uniqueCheckedInVisitors: matchedCheckIns.visitors.length,
      registeredAttended: attendees.length,
      registeredAbsent: absent.length,
      unregisteredVisitors: matchedCheckIns.visitors.filter((visitor) => !visitor.registrationId).length,
      attendanceRate: registrations.length ? attendees.length / registrations.length : 0,
      accommodationRequired: accommodationYes.length,
      accommodationPercent: registrations.length ? accommodationYes.length / registrations.length : 0,
      totalWelcomeKitsGiven: kitsGiven,
      totalWelcomeKitsNotGiven: kitsNotGiven,
      welcomeKitPercent: knownKitStatuses ? kitsGiven / knownKitStatuses : 0,
      knownWelcomeKitStatuses: knownKitStatuses,
      allThreeDays: matchedCheckIns.visitors.filter((visitor) => [1, 2, 3].every((day) => visitor.days.includes(day))),
      dayFourVisitors: dayVisitors[3].visitors,
    },
  };
}

export function filterLeadershipData(analysis, filters) {
  const visitorByRegistration = new Map(
    analysis.visitors.filter((visitor) => visitor.registrationId).map((visitor) => [visitor.registrationId, visitor])
  );
  const allowedRegistrations = analysis.registrations.filter((row) => {
    if (filters.organization !== 'all' && row.organization !== filters.organization) return false;
    if (filters.designation !== 'all' && row.designation !== filters.designation) return false;
    if (filters.city !== 'all' && row.city !== filters.city) return false;
    if (filters.paymentStatus !== 'all' && row.paymentStatus !== filters.paymentStatus) return false;
    if (filters.paymentMode !== 'all' && row.paymentMode !== filters.paymentMode) return false;
    if ((filters.startDate || filters.endDate) && !row.registrationDate) return false;
    if (filters.startDate && row.registrationDate < filters.startDate) return false;
    if (filters.endDate && row.registrationDate > filters.endDate) return false;
    if (filters.day !== 'all') {
      const visitor = visitorByRegistration.get(row.id);
      if (!visitor?.days.includes(Number(filters.day))) return false;
    }
    return true;
  });
  const registrationIds = new Set(allowedRegistrations.map((row) => row.id));
  const selectedCheckIns = analysis.checkIns.filter((row) => {
    if (row.registrationId) {
      if (!registrationIds.has(row.registrationId)) return false;
    } else {
      if (filters.organization !== 'all' && row.organization !== filters.organization) return false;
      if (filters.designation !== 'all' && row.designation !== filters.designation) return false;
      if (filters.city !== 'all' && row.city !== filters.city) return false;
      if (filters.paymentStatus !== 'all' || filters.paymentMode !== 'all' || filters.startDate || filters.endDate) return false;
    }
    return filters.day === 'all' || row.day === Number(filters.day);
  });
  return analyzeLeadershipData(
    allowedRegistrations.map((row) => row.raw),
    selectedCheckIns.map((row) => row.raw)
  );
}

export { amount, dateKey, statusCategory };
