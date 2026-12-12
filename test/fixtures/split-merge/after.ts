export function draw(ctx: CanvasRenderingContext2D, x: number, y: number, label: string): void {
  ctx.fillText(label, x + PADDING_LEFT,
    y + PADDING_TOP + BASELINE_OFFSET, MAX_LABEL_WIDTH);
  const width = ctx.measureText(label).width;
  log(width);
}

export function describe(user: User): string {
  const message = format(user.name, user.email,
    user.title, user.createdAt);
  return message;
}
