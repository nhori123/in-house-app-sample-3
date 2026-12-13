declare module "bootstrap" {
  export class Modal {
    static getOrCreateInstance(element: Element): Modal;

    show(): void;
    hide(): void;
  }

  export class Offcanvas {
    static getOrCreateInstance(element: Element): Offcanvas;

    show(): void;
    hide(): void;
  }
}
