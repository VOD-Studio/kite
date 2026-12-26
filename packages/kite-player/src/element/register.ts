/**
 * register 注册一个自定义元素。同名元素已被注册(重复调用、别的脚本先加载)时跳过,
 * 服务端渲染(没有 customElements)时什么也不做。
 *
 * 只接收构造器、不引用任何具体元素:只用一个元素的页面不会因此带上其它元素的实现。
 */
export function register(name: string, ctor: CustomElementConstructor): void {
  if (typeof customElements === "undefined" || customElements.get(name)) return;
  customElements.define(name, ctor);
}
