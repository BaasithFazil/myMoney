const currency = new Intl.NumberFormat("en-LK", {
  style: "currency",
  currency: "LKR",
  minimumFractionDigits: 2,
});
export const privateMode = () =>
  typeof document !== "undefined" &&
  document.documentElement.classList.contains("private");
export const formatMoney = (minor) =>
  privateMode() ? "••••••" : currency.format(minor / 100);
