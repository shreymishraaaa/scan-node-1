function parseZohoPublicUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname === '/') return null;
  return url;
}

function isZohoFormsUrl(value) {
  const url = parseZohoPublicUrl(value);
  return Boolean(url && /^(forms\.zoho(public)?|zfrmz)\.[a-z]{2,3}(?:\.[a-z]{2,3})?$/i.test(url.hostname));
}

function isZohoCreatorReportUrl(value) {
  const url = parseZohoPublicUrl(value);
  return Boolean(url && /^(creatorapp\.zoho(public)?|creator\.zoho)\.[a-z]{2,3}(?:\.[a-z]{2,3})?$/i.test(url.hostname));
}

module.exports = { isZohoFormsUrl, isZohoCreatorReportUrl };
