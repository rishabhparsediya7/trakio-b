declare module "compromise-numbers" {
  import type nlp from "compromise"

  interface Numbers {
    toNumber(): nlp.Document
  }

  const numbers: nlp.Plugin<{ numbers(n?: number): Numbers }, {}>
  export default numbers
}
