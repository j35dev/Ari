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
