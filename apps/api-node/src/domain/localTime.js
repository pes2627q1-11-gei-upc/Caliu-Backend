// Barcelona time (Europe/Madrid): that of the agenda data and the one the user sees. Ingestion stores all-day
// events from 00:00 to 23:59:59 in this zone, and the start time (`hour`) is also local.
const localTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

// Barcelona date and time of an instant: { year, month (1-12), day, hour, minute, second }.
export function localParts(date) {
  return Object.fromEntries(localTime.formatToParts(date).map(({ type, value }) => [type, Number(value)])
    .filter(([type]) => type !== 'literal'));
}

// Difference in ms between Barcelona time and UTC at this instant (+1 h, or +2 h in summer).
function zoneOffset(ms) {
  const part = localParts(ms);
  const local = new Date(0);
  local.setUTCFullYear(part.year, part.month - 1, part.day);
  local.setUTCHours(part.hour, part.minute, part.second);
  return local.getTime() - ms;
}

// UTC instant of a Barcelona date and time. The second pass corrects the offset if it changes between the two
// instants (DST change).
export function localToUtc(year, month, day, hour = 0, minute = 0) {
  const asUtc = new Date(0);
  asUtc.setUTCFullYear(year, month - 1, day);
  asUtc.setUTCHours(hour, minute, 0, 0);
  const ms = asUtc.getTime();
  return new Date(ms - zoneOffset(ms - zoneOffset(ms)));
}
