import { describe, expect, test } from 'vitest'
import * as THREE from 'three'
import { createEmissiveInstancedMaterial } from './emissiveInstancedMaterial'

describe('createEmissiveInstancedMaterial', () => {
  test('test_createEmissiveInstancedMaterial_onBeforeCompile_multipliesEmissiveByVColor', () => {
    const mat = createEmissiveInstancedMaterial({ emissiveIntensity: 0.85, toneMapped: false })
    expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial)
    expect(mat.color.getHexString()).toBe('ffffff')
    expect(mat.emissive.getHexString()).toBe('ffffff')
    expect(mat.emissiveIntensity).toBe(0.85)
    expect(mat.toneMapped).toBe(false)
    expect(mat.customProgramCacheKey()).toBe('emissive-instanced-vcolor')

    const mockShader = {
      fragmentShader: 'void main() {\n#include <emissivemap_fragment>\n}',
    } as THREE.WebGLProgramParametersWithUniforms
    mat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer)
    expect(mockShader.fragmentShader).toContain('#include <emissivemap_fragment>')
    expect(mockShader.fragmentShader).toContain('totalEmissiveRadiance *= vColor')

    // Second material shares identical shader program cache key
    const mat2 = createEmissiveInstancedMaterial({ emissiveIntensity: 0.45 })
    expect(mat2.toneMapped).toBe(true)
    expect(mat2.customProgramCacheKey()).toBe(mat.customProgramCacheKey())

    mat.dispose()
    mat2.dispose()
  })
})
