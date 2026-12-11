import { Service, PlatformAccessory, CharacteristicValue } from 'homebridge';
import { apiRequest } from './kwikset';
import { UPDATE_ACTUAL_LOCK_STATE_INTERVAL, LOW_BATTERY_LEVEL } from './const';
import { KwiksetHaloPlatform } from './platform';
import { DeviceUpdate } from './subscription';

/**
 * Platform Accessory
 * An instance of this class is created for each accessory your platform registers
 * Each accessory may expose multiple services of different service types.
 */
export class KwiksetHaloAccessory {
  public service: Service;
  public batteryservice: Service;
  private batterylevel;

  /**
   * These are just used to create a working example
   * You should implement your own code to track the state of your accessory
   */
  private lockStates: {
    locked: CharacteristicValue | null;
    isLocking: CharacteristicValue;
  } = {
    // null forces the first poll after each start to sync LockTargetState, even
    // when the real state is UNSECURED, so a stale target from a request
    // interrupted by a restart doesn't get stuck (e.g. "Locking..." in Home app).
    locked: null,
    isLocking: this.platform.Characteristic.LockTargetState.UNSECURED,
  };

  constructor(
    private readonly platform: KwiksetHaloPlatform,
    private readonly accessory: PlatformAccessory,
  ) {
    // set accessory information
    this.accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'Kwikset')
      .setCharacteristic(
        this.platform.Characteristic.Model,
        this.accessory.context.device.modelnumber,
      )
      .setCharacteristic(this.platform.Characteristic.SerialNumber, 'Unknown');

    // get the LightBulb service if it exists, otherwise create a new LightBulb service
    // you can create multiple services for each accessory
    this.service =
      this.accessory.getService(this.platform.Service.LockMechanism) ||
      this.accessory.addService(this.platform.Service.LockMechanism);

    // set the service name, this is what is displayed as the default name on the Home app
    // in this example we are using the name we stored in the `accessory.context` in the `discoverDevices` method.
    this.service.setCharacteristic(
      this.platform.Characteristic.Name,
      accessory.context.device.devicename,
    );

    // each service must implement at-minimum the "required characteristics" for the given service type
    // see https://developers.homebridge.io/#/service/Lightbulb
    this.service
      .getCharacteristic(this.platform.Characteristic.LockTargetState)
      .onSet(this.setShouldLock.bind(this));

    // get the Battery service if it exists, otherwise create a new Battery service
    // you can create multiple services for each accessory
    this.batteryservice =
      this.accessory.getService(this.platform.Service.Battery) ||
      this.accessory.addService(this.platform.Service.Battery);

    /**
     * Creating multiple services of the same type.
     *
     * To avoid "Cannot add a Service with the same UUID another Service without also defining a unique 'subtype' property." error,
     * when creating multiple services of the same type, you need to use the following syntax to specify a name and subtype id:
     * this.accessory.getService('NAME') || this.accessory.addService(this.platform.Service.Lightbulb, 'NAME', 'USER_DEFINED_SUBTYPE_ID');
     *
     * The USER_DEFINED_SUBTYPE must be unique to the platform accessory (if you platform exposes multiple accessories, each accessory
     * can use the same sub type id.)
     */
    this.pollLock();
    setInterval(() => {
      this.pollLock();
    }, UPDATE_ACTUAL_LOCK_STATE_INTERVAL);
  }

  async pollLock() {
    apiRequest(this.platform.log, {
      path: `prod_v1/devices_v2/${this.accessory.context.device.deviceid}`,
      method: 'GET',
    })
      .then((response) => response.json())
      .then((data: any) => data.data[0])
      .then((lock) => {
        this.platform.log.debug(this.accessory.context.device.devicename, lock.doorstatus);
        this.updateLockStatus(lock.doorstatus);
        this.updateBattery(lock.batterypercentage);
        this.accessory
          .getService(this.platform.Service.AccessoryInformation)!
          .setCharacteristic(this.platform.Characteristic.SerialNumber, lock.serialnumber);
      })
      .catch((err) => {
        this.platform.log.warn(
          `Failed to poll status for ${this.accessory.context.device.devicename}: ${err}`,
        );
      });
  }

  /**
   * Apply an update pushed by Kwikset's real-time feed.
   */
  handlePushUpdate(update: DeviceUpdate) {
    if (update.devicestatus) {
      this.platform.log.debug(
        `${this.accessory.context.device.devicename} real-time update: ${update.devicestatus}`,
      );
      this.updateLockStatus(update.devicestatus);
    }
    if (typeof update.batterypercentage === 'number') {
      this.updateBattery(update.batterypercentage);
    }
  }

  private updateLockStatus(status: string | undefined) {
    let lockStatus;

    switch (status) {
      case 'Locked':
        lockStatus = this.platform.Characteristic.LockCurrentState.SECURED;
        break;
      case 'Unlocked':
        lockStatus = this.platform.Characteristic.LockCurrentState.UNSECURED;
        break;
      case 'Jammed':
        lockStatus = this.platform.Characteristic.LockCurrentState.JAMMED;
        break;
      default:
        lockStatus = this.platform.Characteristic.LockCurrentState.UNKNOWN;
    }

    this.service.updateCharacteristic(this.platform.Characteristic.LockCurrentState, lockStatus);
    if (
      lockStatus !== this.lockStates.locked &&
      (lockStatus === this.platform.Characteristic.LockCurrentState.SECURED ||
        lockStatus === this.platform.Characteristic.LockCurrentState.UNSECURED)
    ) {
      // the lock has been manually operated, so we sync LockTargetState too.
      this.lockStates.isLocking = lockStatus;
      this.service.updateCharacteristic(this.platform.Characteristic.LockTargetState, lockStatus);
    }
    this.lockStates.locked = lockStatus;
  }

  private updateBattery(level: number | undefined) {
    if (typeof level !== 'number') {
      return;
    }
    this.batterylevel = level;
    this.batteryservice.updateCharacteristic(this.platform.Characteristic.BatteryLevel, level);
    this.batteryservice.updateCharacteristic(
      this.platform.Characteristic.StatusLowBattery,
      level <= LOW_BATTERY_LEVEL
        ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
        : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL,
    );
  }

  /**
   * Handle "SET" requests from HomeKit
   * These are sent when the user changes the state of an accessory, for example, turning on a Light bulb.
   */
  async setShouldLock(value: CharacteristicValue) {
    // implement your own code to turn your device on/off
    this.lockStates.isLocking = value as any;

    let action;
    switch (value) {
      case this.platform.Characteristic.LockTargetState.SECURED:
        action = 'lock';
        break;
      case this.platform.Characteristic.LockTargetState.UNSECURED:
        action = 'unlock';
        break;
      default:
        this.platform.log.error(`Unrecognized characteristic value for setShouldLock: ${value}`);
    }

    apiRequest(this.platform.log, {
      path: `prod_v1/devices/${this.accessory.context.device.deviceid}/status`,
      method: 'PATCH',
      body: JSON.stringify({
        action,
        source: JSON.stringify({
          name: 'Homebridge',
          device: 'Homebridge',
        }),
      }),
    }).then(async (response) => {
      if (response.ok) {
        switch (value) {
          case this.platform.Characteristic.LockTargetState.SECURED:
            this.lockStates.locked = this.platform.Characteristic.LockCurrentState.SECURED;
            break;
          case this.platform.Characteristic.LockTargetState.UNSECURED:
            this.lockStates.locked = this.platform.Characteristic.LockCurrentState.UNSECURED;
            break;
          default:
            this.lockStates.locked = this.platform.Characteristic.LockCurrentState.UNKNOWN;
        }

        this.service.updateCharacteristic(
          this.platform.Characteristic.LockCurrentState,
          this.lockStates.locked,
        );
      } else {
        this.platform.log.warn(
          `Failed to ${action} ${this.accessory.context.device.devicename}: HTTP ${response.status}`,
        );
        this.revertTargetState();
      }
    }).catch((err) => {
      this.platform.log.warn(
        `Failed to ${action} ${this.accessory.context.device.devicename}: ${err}`,
      );
      this.revertTargetState();
    });
  }

  /**
   * A lock/unlock request failed: put LockTargetState back to the last known real
   * state so the Home app doesn't show "Locking..." / "Unlocking..." forever.
   */
  private revertTargetState() {
    const current = this.lockStates.locked;
    if (
      current === this.platform.Characteristic.LockCurrentState.SECURED ||
      current === this.platform.Characteristic.LockCurrentState.UNSECURED
    ) {
      this.lockStates.isLocking = current;
      this.service.updateCharacteristic(this.platform.Characteristic.LockTargetState, current);
    }
  }
}
