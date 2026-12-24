const label = location.hash.slice(1);
const page = document.querySelector("main");
const button = document.querySelector("#export");
const trap = document.querySelector("#trap");
document.querySelector("#name").textContent = "季度报表 · " + label;
for (let i = 1; i <= 48; i++) {
  const row = document.createElement("div");
  row.innerHTML = "项目 " + String(i).padStart(2, "0") + "<span>¥ " + (7500 + i * 135).toLocaleString() + "</span>";
  page.append(row);
}
const events = { clicks: 0, keys: 0, focus: 0, input: 0, wheel: 0 };
window.addEventListener("click", () => { trap.textContent = "中心点击 " + ++events.clicks; });
window.addEventListener("keydown", () => events.keys++);
window.addEventListener("input", () => events.input++);
window.addEventListener("wheel", () => events.wheel++);
for (const kind of ["focus", "blur", "focusin", "focusout"]) window.addEventListener(kind, () => events.focus++);
page.onscroll = () => { document.querySelector("#pos").textContent = "滚动 " + page.scrollTop + " px"; };
window.snapshot = () => ({ label, ...events, y: page.scrollTop, highlighted: button.classList.contains("mark") });
let hide;
window.applyDemo = kind => {
  if (kind === "point") {
    button.classList.add("mark");
    clearTimeout(hide);
    hide = setTimeout(() => button.classList.remove("mark"), 2500);
  }
  if (kind === "down" || kind === "up") page.scrollTop += kind === "down" ? 240 : -240;
};
