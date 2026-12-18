let residentSwitch: ((url: string) => boolean) | undefined

export function installResidentSwitch(run: (url: string) => boolean) {
  residentSwitch = run
  return () => {
    if (residentSwitch === run) residentSwitch = undefined
  }
}

export const hasResidentSwitch = () => residentSwitch !== undefined
export const switchResidentProject = (url: string) => residentSwitch?.(url) ?? false
