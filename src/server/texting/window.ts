// "Quiet hours": campaigns go out only when it is daytime in every time zone customers are in.
interface Hours {
  timeZones: string[];
  startHour: number;
  endHour: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function hourIn(zone: string, at: number): number {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
    formats.set(zone, format);
  }
  return Number(format.format(at));
}

export const isOpen = (hours: Hours, at: number): boolean =>
  hours.timeZones.every((zone) => {
    const hour = hourIn(zone, at);
    return hour >= hours.startHour && hour < hours.endHour;
  });

/** The next time sending is allowed, to the quarter hour, or null if never within two days. */
export function nextOpen(hours: Hours, at: number): number | null {
  if (isOpen(hours, at)) return at;
  const quarter = 15 * 60 * 1000;
  for (let t = Math.ceil(at / quarter) * quarter; t < at + 48 * 3600 * 1000; t += quarter) if (isOpen(hours, t)) return t;
  return null;
}

/** Checked in both winter and summer. */
export const hoursOverlap = (hours: Hours): boolean =>
  [Date.UTC(2027, 0, 15), Date.UTC(2027, 6, 15)].every((day) => nextOpen(hours, day) !== null);
