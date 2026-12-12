export function save(items: Item[]): void {
  const payload = JSON.stringify(items);
  localStorage.setItem("items", payload);
  notify("saved");
}

export function size(items:Item[]):number{
  return items.length;
}
