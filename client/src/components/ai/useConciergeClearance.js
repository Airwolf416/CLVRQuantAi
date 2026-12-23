import { useEffect } from "react";

// Tuck the floating Concierge/support buttons away while they would cover a
// Trade Ideas card. They stay reachable from the menu and return when clear.
export default function useConciergeClearance(rootRef) {
  useEffect(() => {
    const selector = '[data-testid="button-concierge-open"], [data-testid="button-owner-support-alert"]';
    const check = () => {
      const cards = [...(rootRef.current?.querySelectorAll(".ti-card") || [])].map((el) => el.getBoundingClientRect());
      document.querySelectorAll(selector).forEach((button) => {
        const b = button.getBoundingClientRect();
        const covering = cards.some((c) => c.left < b.right && c.right > b.left && c.top < b.bottom && c.bottom > b.top);
        button.classList.toggle("ti-tucked", covering);
      });
    };
    let frame = 0;
    const onMove = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; check(); }); };
    check();
    document.addEventListener("scroll", onMove, { capture: true, passive: true });
    window.addEventListener("resize", onMove);
    const poll = setInterval(check, 500);
    return () => {
      document.removeEventListener("scroll", onMove, { capture: true });
      window.removeEventListener("resize", onMove);
      clearInterval(poll);
      cancelAnimationFrame(frame);
      document.querySelectorAll(selector).forEach((button) => button.classList.remove("ti-tucked"));
    };
  }, []);
}
