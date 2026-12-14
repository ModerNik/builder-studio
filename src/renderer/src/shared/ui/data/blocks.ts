export function splitState(state: string): { id: string; props: string } {
  const [id, rest = ''] = state.replace(/^minecraft:/, '').split('[')
  return { id, props: rest.replace(/]$/, '').replaceAll(',', ', ') }
}
