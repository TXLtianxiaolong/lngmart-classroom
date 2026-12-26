// One stroke width and grid for the workspaces, forms and directory controls.
const paths = {
  plus: 'M12 5v14M5 12h14',
  target:
    'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 1v5m0 12v5M1 12h5m12 0h5M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  close: 'M6 6l12 12M18 6 6 18',
  tag: 'M3 13.5 13.5 3H21v7.5L10.5 21a2 2 0 0 1-2.8 0L3 16.3a2 2 0 0 1 0-2.8ZM17 7.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0Z',
  person: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.5 21a7.5 7.5 0 0 1 15 0Z',
  chevron: 'm9 5 7 7-7 7',
  edit: 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7 M16.5 4.5l3 3 M9 12l9-9a2.12 2.12 0 0 1 3 3l-9 9-4 1Z',
  order:
    'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2 M8 2h8v4H8z M8 11h8M8 16h5',
  building:
    'M2 21h20 M4 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17 M14 9h5a1 1 0 0 1 1 1v11 M7.5 7h3M7.5 11h3M7.5 15h3M17 13h.25M17 17h.25',
  pin: 'M20 10c0 5.3-8 12-8 12S4 15.3 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  route:
    'M8 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM22 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 18h10a3 3 0 0 0 0-6H6a3 3 0 0 1 0-6h10',
  wallet:
    'M20 8V6a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v10H5a2 2 0 0 1-2-2V7 M21 12h-4a2.5 2.5 0 0 0 0 5h4 M17 14.5h.2',
  receipt: 'M4 21V3l3 2 2-2 3 2 3-2 2 2 3-2v18l-3-2-2 2-3-2-3 2-2-2ZM8 10h8M8 14h5',
  deposit:
    'M12 2v12m-4-4 4 4 4-4M7 6H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-2M7 17h10',
  clock: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 6.5V12l4 2.5',
  truck:
    'M5 18H2V5h13v13H9M15 18h1m4 0h2v-5l-3-5h-4M9 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM20 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  book: 'M12 6C9.5 4 5 3.5 2 4v15c4-1 7-.5 10 1 3-1.5 6-2 10-1V4c-3-.5-7.5 0-10 2v14',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5M12 7.5v.5',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  refresh: 'M21 4v6h-6 M20 9a8.5 8.5 0 1 0-.5 7.2',
  search: 'M17.5 10.25a7.25 7.25 0 1 1-14.5 0 7.25 7.25 0 0 1 14.5 0ZM15.5 15.5 21 21',
  check: 'm4 12 5 5L20 6',
  alert:
    'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0ZM12 9v4M12 17h.01',
  undo: 'M1 4v6h6 M3.51 15a9 9 0 1 0 2.13-9.36L1 10',
  image:
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 15l-5-5L5 21',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM7 11V7a5 5 0 0 1 10 0v4',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10ZM9 12l2 2 4-4',
};
export function icon(name, size = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
