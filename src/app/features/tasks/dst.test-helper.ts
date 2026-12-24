/**
 * Spec-only helper: the ambient timezone's spring-forward sunday and the hour
 * it skips, derived rather than hardcoded so DST cases are exercised in every
 * zone the suite runs in (Berlin transitions in march, Los Angeles two weeks
 * earlier, Sydney in october). Returns null where there is no transition.
 */
export const findSpringForwardSunday = (
  year: number,
): { sunday: Date; missingHour: number } | null => {
  const dayMs = 24 * 60 * 60 * 1000;
  for (let month = 0; month < 12; month++) {
    for (let day = 1; day <= 31; day++) {
      const start = new Date(year, month, day, 0, 0, 0, 0);
      if (start.getDate() !== day || start.getDay() !== 0) {
        continue;
      }
      // A spring-forward day is shorter than 24h.
      if (
        new Date(year, month, day + 1, 0, 0, 0, 0).getTime() - start.getTime() >=
        dayMs
      ) {
        continue;
      }
      // Deliberately starts at 1: a midnight transition (Azores-style 00:00
      // to 01:00) would need "12:30am" phrasing in the consuming specs, so
      // such zones return null and the specs skip, same as no-DST zones.
      for (let hour = 1; hour < 6; hour++) {
        if (new Date(year, month, day, hour, 30, 0, 0).getHours() !== hour) {
          return { sunday: start, missingHour: hour };
        }
      }
    }
  }
  return null;
};

/**
 * Spec-only helper: the ambient timezone's fall-back sunday and the hour that
 * runs twice on it. Returns null where there is no such transition.
 */
export const findFallBackSunday = (
  year: number,
): { sunday: Date; repeatedHour: number } | null => {
  const hourMs = 60 * 60 * 1000;
  for (let day = 1; day <= 366; day++) {
    const sunday = new Date(year, 0, day);
    if (sunday.getDay() !== 0) {
      continue;
    }
    for (let hour = 0; hour < 6; hour++) {
      const start = new Date(year, 0, day, hour).getTime();
      if (new Date(year, 0, day, hour + 1).getTime() - start === 2 * hourMs) {
        return { sunday, repeatedHour: hour };
      }
    }
  }
  return null;
};
