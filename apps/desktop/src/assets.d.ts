/** Vite resolves asset imports (bundled wallpapers) at build time; TS just needs the shape. */
declare module '*.jpg' {
  const src: string
  export default src
}

/** Vite emits the file and resolves the import to its URL. */
declare module '*?url' {
  const url: string
  export default url
}
