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

/** A font file as a data URL (@ari/ui/frame-font). */
declare module '*.woff2?inline' {
  const src: string
  export default src
}
