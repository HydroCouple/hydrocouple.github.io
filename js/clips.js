/*
  Looping clips: each one loads and plays only while it is on screen, and has its own pause button.
  Markup: <figure data-clip><div class="clip-frame"><video controls loop muted playsinline preload="none" poster=...>.
  Without this script, or when the visitor asks for less motion, the clip keeps its poster and its normal controls.
*/
(function () {
  if (!("IntersectionObserver" in window)) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  document.querySelectorAll("[data-clip] video").forEach(function (video) {
    var isPausedByVisitor = false;
    var isOnScreen = false;
    var isCovered = false; // by the next scene, which slides over a pinned one
    var button = document.createElement("button");
    button.type = "button";
    button.className = "clip-toggle";

    function tell() {
      var isStopped = isPausedByVisitor || video.paused;
      button.setAttribute("aria-label", isStopped ? "Play the animation" : "Pause the animation");
      button.classList.toggle("is-stopped", isStopped);
    }
    function play() {
      var started = video.play();
      // A browser that refuses to start it (low power mode) leaves the button ready to play.
      if (started) started.catch(tell);
    }

    video.removeAttribute("controls");
    video.addEventListener("play", tell);
    video.addEventListener("pause", tell);
    button.addEventListener("click", function () {
      isPausedByVisitor = !video.paused;
      if (isPausedByVisitor) video.pause(); else play();
    });
    video.closest("[data-clip]").appendChild(button);
    tell();

    function follow() {
      if (!isOnScreen || isCovered) video.pause();
      else if (!isPausedByVisitor) play();
    }
    new IntersectionObserver(function (entries) {
      isOnScreen = entries[entries.length - 1].isIntersecting;
      follow();
    }, { threshold: 0.25 }).observe(video);

    var scenes = Array.prototype.slice.call(document.querySelectorAll(".scene"));
    var next = scenes[scenes.indexOf(video.closest(".scene")) + 1];
    if (next && video.closest(".scene")) new IntersectionObserver(function (entries) {
      isCovered = entries[entries.length - 1].isIntersecting;
      follow();
    }, { rootMargin: "0px 0px -60% 0px" }).observe(next);
  });
})();
