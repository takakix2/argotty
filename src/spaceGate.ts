// spaceGate.ts: whether the space is shown.
//
// Set this to `import.meta.env.DEV` to hide the space in release builds, for example while the production
// Worker does not serve it (a signed-in device would otherwise show a tab that fails to sync).
export const SPACE_ON: boolean = true;
