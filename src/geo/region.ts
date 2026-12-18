// Country-dependent rules: driving side, units, marking colours and architecture.
const LEFT = new Set('GB IE JP AU NZ IN ZA HK MO SG MY TH ID PK BD LK NP BT KE UG TZ ZM ZW MW MZ BW NA LS SZ MU SC CY MT JM BS BB TT GY SR FJ PG WS TO KI TV SB NR BN TL MV AG DM GD KN LC VC VG VI KY BM AI MS TC FK SH IM JE GG CK NU'.split(' '));
const MPH = new Set('US GB LR PR GU VI AS MP IM JE GG FK AI VG KY MS TC BS BZ'.split(' '));
const YELLOW_CENTER = new Set('US CA MX BR AR CL CO PE VE EC BO PY UY PR NO FI'.split(' '));

export type ArchStyle = 'us' | 'uk' | 'continental' | 'french' | 'mediterranean' | 'japan' | 'gulf' | 'persian' | 'latam' | 'oceania' | 'generic';

export interface RegionRules {
  country: string; // ISO 3166-1 alpha-2, '' if unknown
  drivesLeft: boolean;
  units: 'mph' | 'kmh';
  centerLine: 'yellow' | 'white';
  style: ArchStyle;
}

const STYLE: Record<string, ArchStyle> = {
  US: 'us', CA: 'us',
  GB: 'uk', IE: 'uk',
  FR: 'french', BE: 'french', LU: 'french',
  IT: 'mediterranean', ES: 'mediterranean', PT: 'mediterranean', GR: 'mediterranean', MC: 'mediterranean', MT: 'mediterranean', HR: 'mediterranean', CY: 'mediterranean',
  DE: 'continental', NL: 'continental', AT: 'continental', CH: 'continental', DK: 'continental', SE: 'continental', NO: 'continental', FI: 'continental', PL: 'continental', CZ: 'continental',
  JP: 'japan', KR: 'japan', TW: 'japan',
  AE: 'gulf', QA: 'gulf', SA: 'gulf', KW: 'gulf', BH: 'gulf', OM: 'gulf',
  IR: 'persian', IQ: 'persian', AF: 'persian', TR: 'persian', EG: 'persian', JO: 'persian', SY: 'persian', LB: 'persian', MA: 'persian',
  BR: 'latam', MX: 'latam', AR: 'latam', CO: 'latam', CL: 'latam', PE: 'latam',
  AU: 'oceania', NZ: 'oceania', ZA: 'oceania',
};

export function regionFor(country: string): RegionRules {
  const c = (country || '').toUpperCase();
  return {
    country: c,
    drivesLeft: LEFT.has(c),
    units: MPH.has(c) ? 'mph' : 'kmh',
    centerLine: YELLOW_CENTER.has(c) ? 'yellow' : 'white',
    style: STYLE[c] ?? 'generic',
  };
}
