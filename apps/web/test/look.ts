/** What a control looks like at rest, for comparing it with a plain copy of the same primitive. */
export function look(element: Element) {
  const style = getComputedStyle(element);
  const icon = element.querySelector("svg");
  return {
    height: style.height,
    // A flex item reports auto where nothing sets one, which a block reports as 0.
    minHeight: style.minHeight === "auto" ? "0px" : style.minHeight,
    padding: style.padding,
    borderRadius: style.borderRadius,
    borderColor: style.borderColor,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    lineHeight: style.lineHeight,
    color: style.color,
    backgroundColor: style.backgroundColor,
    boxShadow: style.boxShadow,
    icon: icon && `${getComputedStyle(icon).width} ${getComputedStyle(icon).height}`,
  };
}
