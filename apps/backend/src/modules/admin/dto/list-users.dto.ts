import { IsIn, IsOptional } from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto';

export class ListUsersDto extends PaginationDto {
  @IsOptional()
  @IsIn(['user', 'creator', 'admin'])
  role?: 'user' | 'creator' | 'admin';

  @IsOptional()
  @IsIn(['free', 'active', 'expired', 'cancelled'])
  membership?: 'free' | 'active' | 'expired' | 'cancelled';

  @IsOptional()
  @IsIn(['true', 'false'])
  verified?: 'true' | 'false';
}
