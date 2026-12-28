// A new project: its folder name and starter build.yaml. Shared by the app and tests
// (no Node imports).

/** Folder and project names follow the schema: lowercase words joined by hyphens. */
export const PROJECT_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** "Plant Sensor v2!" → "plant-sensor-v2". */
export function slugify(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Why a name cannot be used, or null when it can. */
export function projectNameProblem(name: string, existing: string[]): string | null {
  if (!name) return 'Give the project a name';
  if (!PROJECT_NAME.test(name)) return 'Use lowercase letters, digits and single hyphens';
  if (existing.includes(name)) return `projects/${name} already exists`;
  return null;
}

/** The starter spec: the board on a full breadboard (anchored at j2, which fits every board), waiting for parts and nets. */
export function starterSpec(name: string, description: string, board: string): string {
  const desc = description.trim();
  return [
    '# yaml-language-server: $schema=../../schema/build.schema.json',
    'spec: 1',
    `project: ${name}`,
    ...(desc ? [`description: ${JSON.stringify(desc)}`] : []),
    `board: { ref: U1, part: ${board} }`,
    '',
    'parts: []',
    '',
    'nets: []',
    '',
    'layout:',
    '  breadboard:',
    '    board: full',
    '    place:',
    '      U1: { at: j2 }',
    '    wires: []',
    '',
  ].join('\n');
}
