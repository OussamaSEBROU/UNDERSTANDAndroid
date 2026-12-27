export type Theme = "light" | "dark";
const KEY = "understand:theme";

export const getTheme = (): Theme => (localStorage.getItem(KEY) === "dark" ? "dark" : "light");
export const applyTheme = (theme: Theme) => {
  localStorage.setItem(KEY, theme);
  document.documentElement.dataset.theme = theme;
};
applyTheme(getTheme());
