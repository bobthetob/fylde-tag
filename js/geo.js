// Game coordinates (metres: x = east, z = south, from British National Grid E 332710, N 440460)
// <-> latitude / longitude (WGS84). Quadratic fit to the exact OSTN15 transform: under 10 cm error
// within 6 km of the map centre (covers Rossall to Blackpool Tower). Regenerate if the centre moves.
const LAT = [53.8560006394925, 1.299098472699438e-07, -8.98631399296805e-06, -9.744284736804747e-13, -4.7776030228536684e-14, -1.491941875288056e-14];
const LON = [-3.024488606504194, 1.5200414948169397e-05, 2.1937700948802735e-07, 1.8686388767179436e-14, -3.2486154423728577e-12, -6.463376552988832e-14];
const O = [53.856000896337456, -3.0244884428647425];
const X = [0.011187133520503658, 1605.694671568473, 65773.98776857453, 14.722314178876218, -1564.6988491574132, 14.82735212181501];
const Z = [-0.028419390245679285, -111257.04726035742, 950.8526264167033, -19.670238001082907, -6.284749650285789, -469.2292523662909];

const q = (c, a, b) => c[0] + c[1] * a + c[2] * b + c[3] * a * a + c[4] * a * b + c[5] * b * b;

/** game (x, z) -> [lat, lon] */
export function toLatLon(x, z) { return [q(LAT, x, z), q(LON, x, z)]; }

/** [lat, lon] -> game [x, z] */
export function toGame(lat, lon) { const a = lat - O[0], b = lon - O[1]; return [q(X, a, b), q(Z, a, b)]; }
