declare module '@sutton-signwriting/font-db' {
  const font: {
    db: { query(sql: string): Promise<{ symkey: string; width: number; height: number }[]> };
    fsw: {
      symbolNormalize(symbol: string): Promise<string>;
      symbolSvg(symbol: string): Promise<string>;
      signSvg(sign: string): Promise<string>;
      columnsSvg(text: string, options: { dynamic: boolean; height: number }): Promise<string[]>;
    };
  };
  export default font;
}
