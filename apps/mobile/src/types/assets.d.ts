/** Metro/Jest asset imports resolve to a numeric asset ID. */
declare module '*.png' {
  const source: number;
  export default source;
}
