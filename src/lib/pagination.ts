export function pageWindow(total: number, requested: number) {
  const take = 25;
  const pageCount = Math.max(1, Math.ceil(total / take));
  const page = Number.isSafeInteger(requested) ? Math.min(pageCount, Math.max(1, requested)) : 1;
  return { page, pageCount, skip: (page - 1) * take, take };
}
