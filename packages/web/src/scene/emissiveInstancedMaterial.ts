import * as THREE from 'three'

const EMISSIVE_V_COLOR_PATCH = `#include <emissivemap_fragment>
#if defined( USE_COLOR_ALPHA )
  totalEmissiveRadiance *= vColor.rgb;
#elif defined( USE_COLOR )
  totalEmissiveRadiance *= vColor;
#endif`

export interface EmissiveInstancedMaterialOptions {
  emissiveIntensity: number
  toneMapped?: boolean
}

/**
 * Creates a MeshStandardMaterial whose emissive radiance is modulated per-instance by
 * `instanceColor` (`vColor`), matching per-color `color={c} emissive={c}` materials
 * without splitting draw calls or remounting InstancedMesh buffers on 24-bit color updates.
 * Callers must call `material.dispose()` on unmount.
 */
export function createEmissiveInstancedMaterial(
  opts: EmissiveInstancedMaterialOptions,
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: opts.emissiveIntensity,
    toneMapped: opts.toneMapped ?? true,
  })
  material.customProgramCacheKey = () => 'emissive-instanced-vcolor'
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      EMISSIVE_V_COLOR_PATCH,
    )
  }
  return material
}
