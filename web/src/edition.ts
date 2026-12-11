// Whether this is the hosted (managed) edition. The same app serves both; only a few sections (plan, usage) exist in the hosted one.
let hosted = false;
export const setHosted = (value: boolean) => { hosted = value; };
export const isHosted = () => hosted;
