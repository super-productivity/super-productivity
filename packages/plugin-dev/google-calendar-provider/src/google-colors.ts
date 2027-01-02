/**
 * Colors as shown on calendar.google.com. The API reports an older palette, so
 * its values can't be used directly.
 */
export const GOOGLE_EVENT_COLORS: { id: string; name: string; color: string }[] = [
  { id: '11', name: 'Tomato', color: '#d50000' },
  { id: '4', name: 'Flamingo', color: '#e67c73' },
  { id: '6', name: 'Tangerine', color: '#f4511e' },
  { id: '5', name: 'Banana', color: '#f6bf26' },
  { id: '2', name: 'Sage', color: '#33b679' },
  { id: '10', name: 'Basil', color: '#0b8043' },
  { id: '7', name: 'Peacock', color: '#039be5' },
  { id: '9', name: 'Blueberry', color: '#3f51b5' },
  { id: '1', name: 'Lavender', color: '#7986cb' },
  { id: '3', name: 'Grape', color: '#8e24aa' },
  { id: '8', name: 'Graphite', color: '#616161' },
];

const WEB_CALENDAR_COLORS: Record<string, string> = {
  '#ac725e': '#795548',
  '#d06b64': '#e67c73',
  '#f83a22': '#d50000',
  '#fa573c': '#f4511e',
  '#ff7537': '#ef6c00',
  '#ffad46': '#f09300',
  '#42d692': '#009688',
  '#16a765': '#0b8043',
  '#7bd148': '#7cb342',
  '#b3dc6c': '#c0ca33',
  '#fbe983': '#e4c441',
  '#fad165': '#f6bf26',
  '#92e1c0': '#33b679',
  '#9fe1e7': '#039be5',
  '#9fc6e7': '#4285f4',
  '#4986e7': '#3f51b5',
  '#9a9cff': '#7986cb',
  '#b99aff': '#b39ddb',
  '#c2c2c2': '#616161',
  '#cabdbf': '#a79b8e',
  '#cca6ac': '#ad1457',
  '#f691b2': '#d81b60',
  '#cd74e6': '#8e24aa',
  '#a47ae2': '#9e69af',
};

export const getEventColor = (colorId?: string): string | undefined =>
  GOOGLE_EVENT_COLORS.find((c) => c.id === colorId)?.color;

export const toWebCalendarColor = (apiColor: string): string =>
  WEB_CALENDAR_COLORS[apiColor.toLowerCase()] ?? apiColor;
