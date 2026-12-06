declare const __MOMO_MUSIC_PRODUCT__: Readonly<{
  productName: string;
  title: string;
  storageNamespace: string;
  brandAccent: string;
  logo: string;
  favicon: string;
}>;

export const product = __MOMO_MUSIC_PRODUCT__;

export function storageKey(key: string): string {
  return `${product.storageNamespace}.${key}`;
}
