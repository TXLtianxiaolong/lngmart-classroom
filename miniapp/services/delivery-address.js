function addressDetailUrl(id) {
  return '/pages/address-detail/index?deliveryAddressId=' + encodeURIComponent(id);
}

function validCoordinates(point) {
  if (
    !Number.isFinite(point?.latitude) ||
    !Number.isFinite(point?.longitude) ||
    Math.abs(point.latitude) > 90 ||
    Math.abs(point.longitude) > 180
  ) {
    return null;
  }
  return { latitude: point.latitude, longitude: point.longitude };
}

module.exports = { addressDetailUrl, validCoordinates };
