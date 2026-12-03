// Sets the theme before first paint so there is no flash. A file of its own, so the page needs no inline script.
document.documentElement.dataset.theme =
	localStorage.getItem("mw_theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
