/**
 * @fileoverview Defines the `invite-qr` cartridge, exposing a "Share Cohort QR" action for generating zero-server cohort invitations.
 * When triggered, it packs the active cohort ID and key from reactive state via `share.packLink`, safely parses the corresponding QR code SVG via `DOMParser` (`image/svg+xml`), and presents a truncated invite link using `ui.openModal`.
 * Copying the invite link writes the full URL to the system clipboard and closes the modal, and `dispose()` explicitly closes and removes any open invite modal.
 */
export default ({ tags: { div, p, code, button }, share, state, toast, ui }) => {
  let activeModal = null;
  let disposed = false;

  const parseQrSvg = (svgMarkup) => {
    const doc = new DOMParser().parseFromString(String(svgMarkup || ""), "image/svg+xml");
    const root = doc.documentElement;
    if (!root || root.localName !== "svg" || doc.querySelector("parsererror")) {
      return null;
    }
    return document.importNode(root, true);
  };

  const closeModal = () => {
    const modal = activeModal;
    activeModal = null;
    if (!modal) return;
    if (typeof modal === "function") {
      modal();
      return;
    }
    if (typeof modal.close === "function") {
      try { modal.close(); } catch {}
    }
    if (typeof modal.remove === "function") {
      modal.remove();
    }
  };

  return {
    id: "invite-qr",
    action: {
      label: "Share Cohort QR",
      run: async () => {
        const link = await share.packLink({
          cohort: state.cohortId.val || "cohort-1",
          key: state.cohortKey.val || "demo-key"
        });
        if (disposed) return;

        closeModal();

        const qrBox = div({ style: "max-width:220px;margin:0 auto" });
        const svgNode = parseQrSvg(share.qrSvg(link));
        if (svgNode) {
          qrBox.append(svgNode);
        } else {
          qrBox.append(p("Unable to render QR code."));
        }

        const content = div(
          qrBox,
          p(code(link.slice(0, 48) + "...")),
          button(
            {
              type: "button",
              onclick: async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  toast?.("Invite link copied");
                } catch {
                  toast?.("Could not copy invite link");
                }
                closeModal();
              }
            },
            "Copy Link & Close"
          )
        );

        activeModal = ui.openModal("Zero-Server Cohort Invite", content);
        if (activeModal && typeof activeModal.addEventListener === "function") {
          const current = activeModal;
          current.addEventListener(
            "close",
            () => {
              if (activeModal === current) activeModal = null;
            },
            { once: true }
          );
        }
      }
    },
    dispose() {
      disposed = true;
      closeModal();
    }
  };
};
