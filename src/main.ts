import { mount } from "svelte";
import App from "./ui/App.svelte";
import "@fontsource/ibm-plex-sans-jp/400.css";
import "@fontsource/ibm-plex-sans-jp/500.css";
import "@fontsource/ibm-plex-sans-jp/600.css";
import "./ui/global.css";

const target = document.querySelector("#app");
if (target) {
  mount(App, { target });
}
