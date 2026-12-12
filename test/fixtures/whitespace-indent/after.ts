export function save(items: Item[]): void {
  if (items.length > 0) {
    const payload = JSON.stringify(items);
    localStorage.setItem("items", payload);
    notify("saved");
  }
}

export function size(items: Item[]): number {
  return items.length;
}
