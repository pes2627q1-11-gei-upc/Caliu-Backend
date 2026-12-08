// Hora de Barcelona (Europe/Madrid): la de les dades de l'agenda i la que veu l'usuari. La ingesta desa els actes
// de dia sencer de 00:00 a 23:59:59 en aquesta zona, i l'hora d'inici (`hour`) també és local.
const localTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

// Data i hora de Barcelona d'un instant: { year, month (1-12), day, hour, minute, second }.
export function localParts(date) {
  return Object.fromEntries(localTime.formatToParts(date).map(({ type, value }) => [type, Number(value)])
    .filter(([type]) => type !== 'literal'));
}

// Diferència en ms entre l'hora de Barcelona i UTC en aquest instant (+1 h o +2 h a l'estiu).
function zoneOffset(ms) {
  const part = localParts(ms);
  const local = new Date(0);
  local.setUTCFullYear(part.year, part.month - 1, part.day);
  local.setUTCHours(part.hour, part.minute, part.second);
  return local.getTime() - ms;
}

// Instant UTC d'una data i hora de Barcelona. La segona passada corregeix el desfasament si canvia entre els dos
// instants (canvi d'hora).
export function localToUtc(year, month, day, hour = 0, minute = 0) {
  const asUtc = new Date(0);
  asUtc.setUTCFullYear(year, month - 1, day);
  asUtc.setUTCHours(hour, minute, 0, 0);
  const ms = asUtc.getTime();
  return new Date(ms - zoneOffset(ms - zoneOffset(ms)));
}
