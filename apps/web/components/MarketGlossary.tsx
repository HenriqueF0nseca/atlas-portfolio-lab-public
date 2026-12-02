export default function MarketGlossary() {
  return <details>
    <summary>Dados e glossário</summary>
    <dl>
      <dt>Fecho bruto</dt><dd>Preço de fecho na moeda do listing. Avalia a posição depois de aplicar os splits confirmados.</dd>
      <dt>Fecho ajustado</dt><dd>Série corrigida pelo fornecedor para comparar desempenho ao longo do tempo.</dd>
      <dt>Cotação recolhida</dt><dd>Último preço indicado pela fonte, com o respetivo timestamp. As observações podem ter intervalos irregulares.</dd>
      <dt>Fecho em cache</dt><dd>Última resposta guardada. Em caso de falha do fornecedor, a ficha indica a idade da observação.</dd>
      <dt>Ex-dividendo</dt><dd>Primeiro dia em que uma compra já não dá direito à distribuição anunciada.</dd>
      <dt>TWR estimada</dt><dd>Encadeia os retornos entre avaliações e procura neutralizar o efeito dos fluxos externos.</dd>
      <dt>XIRR</dt><dd>Usa os fluxos datados para estimar uma taxa anualizada. Requer saldos e fluxos conciliáveis.</dd>
      <dt>Beta</dt><dd>Estima a relação dos retornos da carteira com os da referência, a partir de pelo menos 60 observações alinhadas.</dd>
    </dl>
  </details>;
}
