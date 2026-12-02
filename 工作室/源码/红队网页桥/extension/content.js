// v1.1.0 起已统一由 background.js（Service Worker）通过 chrome.scripting.executeScript 按需执行自包含页面函数，
// 不再依赖静态注入的 content_scripts 或页面内定时器，避免后台标签页节流与双脚本冲突。
