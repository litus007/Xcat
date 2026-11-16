import { BxIcon } from "@utils/bx-icon";
import { createButton, ButtonStyle, CE } from "@utils/html";
import { VirtualPad } from "@modules/virtual-pad";
import { BaseGameBarAction } from "./base-action";
import { t } from "@utils/translation";

/** Botó de la barra del joc per mostrar/amagar el mando digital en pantalla (a qualsevol dispositiu). */
export class VirtualPadAction extends BaseGameBarAction {
    $content: HTMLElement;
    private readonly pad = VirtualPad.getInstance();

    constructor() {
        super();

        const $btnShow = createButton({
            style: ButtonStyle.GHOST,
            icon: BxIcon.CONTROLLER,
            title: t('virtual-pad-show'),
            onClick: this.onClick,
        });

        const $btnHide = createButton({
            style: ButtonStyle.GHOST,
            icon: BxIcon.CONTROLLER,
            title: t('virtual-pad-hide'),
            onClick: this.onClick,
            classes: ['bx-activated'],
        });

        this.$content = CE('div', false, $btnShow, $btnHide);
        this.reset();

        // El mando també pot canviar sol (entra/surt un mòbil): el botó sempre reflecteix l'estat real
        this.pad.onVisibilityChanged(visible => {
            this.$content.dataset.activated = visible.toString();
        });
    }

    onClick = (e: Event) => {
        super.onClick(e);
        this.$content.dataset.activated = this.pad.toggle().toString();
    }

    reset(): void {
        this.$content.dataset.activated = this.pad.isVisible().toString();
    }
}
