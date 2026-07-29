// netlify/functions/properties.js
// Proxies OneMap reverse geocode calls and handles token refresh automatically.
// Set ONEMAP_EMAIL and ONEMAP_PASSWORD as Netlify environment variables.

let cachedToken = null;
let tokenExpiry = 0;

async function getToken() {
  if (cachedToken && Date.now() / 1000 < tokenExpiry - 300) {
    return cachedToken;
  }
  const res = await fetch('https://www.onemap.gov.sg/api/auth/post/getToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: process.env.ONEMAP_EMAIL,
      password: process.env.ONEMAP_PASSWORD,
    }),
  });
  const data = await res.json();
  if (!data.access_token) {
    throw new Error('Token refresh failed — check ONEMAP_EMAIL and ONEMAP_PASSWORD env vars.');
  }
  cachedToken = data.access_token;
  tokenExpiry = data.expiry_timestamp || Date.now() / 1000 + 259200;
  return cachedToken;
}

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function offset(lat, lng, dLat, dLng) {
  return [
    lat + dLat / 111111,
    lng + dLng / (111111 * Math.cos((lat * Math.PI) / 180)),
  ];
}

exports.handler = async function (event) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  const params = event.queryStringParameters || {};
  const { lat, lng } = params;
  if (!lat || !lng) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'lat and lng required' }) };
  }

  const la = parseFloat(lat), ln = parseFloat(lng);
  if (isNaN(la) || isNaN(ln)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid coordinates' }) };
  }

  try {
    const token = await getToken();

    const pts = [
      [la, ln],
      offset(la, ln, 500, 0),
      offset(la, ln, -500, 0),
      offset(la, ln, 0, 500),
      offset(la, ln, 0, -500),
    ];

    const seen = new Set();
    const all = [];

    await Promise.all(
      pts.map(async ([pla, pln]) => {
        try {
          const r = await fetch(
            `https://www.onemap.gov.sg/api/public/revgeocode?location=${pla},${pln}&token=${token}&buffer=500&addressType=All&otherFeatures=N`
          );
          if (!r.ok) return;
          const d = await r.json();
          (d.GeocodeInfo || []).forEach((p) => {
            if (!p.POSTALCODE || p.POSTALCODE === 'NIL') return;
            if (seen.has(p.POSTALCODE)) return;
            const plat = parseFloat(p.LATITUDE);
            const plng = parseFloat(p.LONGITUDE || p.LONGTITUDE);
            if (isNaN(plat) || isNaN(plng)) return;
            const dist = haversine(la, ln, plat, plng);
            if (dist > 1000) return;
            seen.add(p.POSTALCODE);
            all.push({ ...p, _dist: Math.round(dist) });
          });
        } catch (e) {
          // silently skip failed sub-calls
        }
      })
    );

    const properties = all
      .filter((p) => p._dist > 10)
      .sort((a, b) => a._dist - b._dist);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ properties, count: properties.length }),
    };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message }) };
  }
};
