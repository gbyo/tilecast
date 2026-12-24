/** Photographs that templates copy to the media library. See CREDITS.md. */
export const templatePhotos = {
  bobcat: "Bobcat",
  "colored-pencils": "Colored pencils",
  "lunch-tray": "Lunch tray",
  "pumpkin-patch": "Pumpkin patch",
  "strawberry-basket": "Strawberry basket",
} as const;

export type TemplatePhoto = keyof typeof templatePhotos;
