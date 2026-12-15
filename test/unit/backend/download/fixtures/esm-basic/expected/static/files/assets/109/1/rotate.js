var Rotate = pc.createScript('rotate');

Rotate.attributes.add('speed', { type: 'number', default: 10 });

Rotate.prototype.update = function (dt) {
    this.entity.rotate(0, this.speed * dt, 0);
};
